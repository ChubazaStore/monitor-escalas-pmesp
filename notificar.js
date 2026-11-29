// ─────────────────────────────────────────────────────────────────────────
// Envia as notificações do Telegram com base no que o monitor.js encontrou.
// Roda DEPOIS da VPN da PMESP ser desconectada (veja monitorar.yml) — se
// rodasse com a VPN ainda ligada, o Telegram fica inacessível atrás do túnel
// e o envio trava/falha com ETIMEDOUT.
// Lê o arquivo resultado.json (gravado pelo monitor.js) e manda:
//   - as escalas novas, AGRUPADAS por AISP (uma mensagem por área, não uma
//     por escala — o Telegram limita a ~1 mensagem/segundo pro mesmo chat,
//     então mandar uma por escala em runs com muitas novidades de uma vez
//     estourava esse limite e várias mensagens ficavam pra trás silenciosamente);
//   - um resumo final, sempre (ache ou não escala), com todas as áreas.
// Também tem espera entre envios + nova tentativa automática se o Telegram
// recusar por excesso de mensagens (HTTP 429), pra não perder nada.
// ─────────────────────────────────────────────────────────────────────────

const fs = require("fs");
const path = require("path");
const { abreviarAno, formatarLinhaEscala, montarMensagensDoGrupo } = require("./mensagens"); // código único das mensagens (mensagens.js)

const TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID; // canal do M1 (padrão)
// ⚠️ GENERALIZADO 27/08/2026 (a pedido do usuário, ao acrescentar o M3):
// em vez de checar módulo por módulo individualmente (o que já causou um
// bug real — esqueci de conectar o TELEGRAM_CHAT_ID_M5 no workflow), os
// módulos além do M1 agora vivem num mapa só. Pra adicionar um módulo novo
// no futuro, basta: 1) adicionar aqui uma linha nesse mapa, 2) cadastrar o
// secret TELEGRAM_CHAT_ID_M<N> no GitHub, 3) adicionar essa mesma variável
// na seção "env" do passo "Enviar notificações no Telegram" no monitorar.yml
// (esse último passo é o que falhou silenciosamente da vez passada — não
// esquecer!).
const CANAL_POR_MODULO = {
    M5: process.env.TELEGRAM_CHAT_ID_M5,
    M3: process.env.TELEGRAM_CHAT_ID_M3
};
function canalParaModulo(modulo) {
    if (!modulo || modulo === "M1") return TELEGRAM_CHAT_ID;
    return CANAL_POR_MODULO[modulo]; // undefined se esse módulo não tiver canal configurado ainda
}
// Rótulo do módulo/turno mostrado no resumo (ex: "[M1]"). Configurável via
// variável do GitHub Actions (vars.MODULO_LABEL no monitorar.yml) — assim,
// se um dia esse mesmo código for reaproveitado pra outro módulo (M2, M3...),
// basta trocar a variável, sem precisar editar o código.
const MODULO_LABEL = process.env.MODULO_LABEL || "M1";
const RESULTADO_PATH = path.join(__dirname, "resultado.json");

// Pausa mínima entre mensagens pro mesmo chat — o Telegram recomenda não passar
// de ~1 msg/segundo pro mesmo destinatário.
// CORREÇÃO 01/08/2026 (bug real, confirmado): o Telegram permite no máximo
// 20 mensagens por minuto pro MESMO grupo/canal (limite oficial — ver
// https://core.telegram.org/bots/faq). O valor antigo (1200ms = ~50 msg/min)
// nunca dava problema em checagens normais (poucas escalas novas por vez),
// mas quando o seen.json foi resetado, a checagem seguinte tratou TODAS as
// escalas atuais como "novas" de uma vez (~30-40 mensagens), estourando esse
// limite logo no início — o Telegram passou a recusar com erro 429, e mesmo
// com as novas tentativas automáticas, isso pode consumir tempo/tentativas
// demais até nada sair de verdade. 3300ms fica seguro (~18 msg/min, com
// margem) mesmo numa enxurrada grande de mensagens de uma vez só.
const PAUSA_ENTRE_ENVIOS_MS = 3300;
function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

async function enviarTelegram(texto, chatIdDestino) {
    var destino = chatIdDestino || TELEGRAM_CHAT_ID;
    if (!TELEGRAM_BOT_TOKEN || !destino) {
        console.warn("⚠️ TELEGRAM_BOT_TOKEN / chat_id de destino não configurados — pulando envio.");
        return;
    }
    var url = "https://api.telegram.org/bot" + TELEGRAM_BOT_TOKEN + "/sendMessage";
    var MAX_TENTATIVAS = 5;
    for (var tentativa = 1; tentativa <= MAX_TENTATIVAS; tentativa++) {
        // CORREÇÃO 28/11/2026: se a rede cair, o fetch lança erro e antes isso
        // derrubava o script inteiro, deixando as demais pendências sem envio.
        // Agora a falha é registrada e o envio segue pra próxima. Não repete:
        // a mensagem pode ter sido entregue, e repetir duplicaria.
        var resp;
        try {
            resp = await fetch(url, {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ chat_id: destino, text: texto, parse_mode: "HTML" })
            });
        } catch (e) {
            console.warn("⚠️ Erro de rede ao enviar Telegram (envio incerto, NÃO vou repetir pra não duplicar): " + e.message);
            return false;
        }
        var data = await resp.json().catch(() => ({}));
        if (data.ok) return true;

        // 429 = "Too Many Requests" — o Telegram manda quanto tempo esperar em
        // data.parameters.retry_after (segundos). Espera esse tempo e tenta de novo
        // em vez de simplesmente perder a mensagem.
        if (resp.status === 429 && data.parameters && data.parameters.retry_after) {
            var esperaMs = (data.parameters.retry_after + 1) * 1000;
            console.warn("⏳ Telegram pediu pra esperar " + data.parameters.retry_after + "s (tentativa " + tentativa + "/" + MAX_TENTATIVAS + ")...");
            await dormir(esperaMs);
            continue;
        }
        console.error("❌ Falha ao enviar Telegram:", JSON.stringify(data));
        return false;
    }
    console.error("❌ Desisti de enviar essa mensagem depois de " + MAX_TENTATIVAS + " tentativas.");
    return false;
}

// ── Agrupa as escalas novas por AISP, pra mandar TODAS as escalas de uma
// mesma área numa única mensagem (em vez de 1 mensagem por escala).
//
// ⚠️ CORREÇÃO 31/07/2026 (bug real, confirmado pelo usuário vendo os avisos
// chegarem "de trás pra frente" no Telegram): usar um objeto comum ({}) aqui
// pra agrupar por AISP parecia inofensivo, mas o JavaScript tem uma regra
// própria pra objetos comuns — quando as CHAVES são números (mesmo que como
// string, tipo "85760"), ele reordena essas chaves em ordem NUMÉRICA
// CRESCENTE automaticamente, ignorando totalmente a ordem em que foram
// inseridas. Como as AISPs vão de 85760 (25 de Março, a 1ª da lista) até
// 85741 (Feira da Madrugada, a última), essa reordenação automática INVERTIA
// a sequência de envio: a 1ª área da lista (85760, maior número) virava a
// ÚLTIMA mensagem enviada. Corrigido usando um Map em vez de objeto comum —
// Map SEMPRE preserva a ordem de inserção, não importa o tipo da chave.
function agruparPorArea(novos) {
    var porAisp = new Map();
    novos.forEach(function (n) {
        if (!porAisp.has(n.aisp)) porAisp.set(n.aisp, { nome: n.nome, aisp: n.aisp, modulo: n.modulo || "M1", itens: [] });
        porAisp.get(n.aisp).itens.push(n);
    });
    return Array.from(porAisp.values());
}



// O Telegram tem um limite físico de ~4096 caracteres por mensagem. Em vez de
// cortar num número fixo de escalas, junta o MÁXIMO que couber de verdade
// dentro desse limite, e só abre uma mensagem nova quando realmente não cabe
// mais nada — assim, áreas com poucas escalas saem tudo numa mensagem só, e
// só áreas com MUITAS escalas (que não cabem de jeito nenhum) viram 2+ mensagens.

(async function main() {
    var resultado;
    try {
        resultado = JSON.parse(fs.readFileSync(RESULTADO_PATH, "utf8"));
    } catch (e) {
        console.log("ℹ️ Nenhum resultado.json encontrado — nada pra notificar (provavelmente a checagem nem rodou).");
        return;
    }

    if (resultado.erro) {
        // ⚠️ CORREÇÃO 15/08/2026 (a pedido do usuário): erros técnicos da
        // checagem (ex: falha de VPN, timeout) NÃO são mais enviados pro
        // canal do Telegram — o público do canal não deve ver esse tipo de
        // mensagem, que não tem utilidade pra quem só quer saber de escala
        // nova. O erro continua aparecendo no log do GitHub Actions
        // normalmente, que é onde a investigação de problemas acontece.
        console.log("⚠️ A checagem deu erro (não notificado no Telegram, só aqui no log): " + resultado.erro);
        return;
    }

    var novos = resultado.novos || [];
    var resultadoPorArea = resultado.resultadoPorArea || [];
    var agora = resultado.agora || new Date().toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" });

    var grupos = agruparPorArea(novos);
    var totalMensagens = grupos.reduce(function (soma, g) { return soma + montarMensagensDoGrupo(g).length; }, 0);
    console.log("📨 " + novos.length + " escala(s) nova(s) em " + grupos.length + " área(s) — vão sair em " + totalMensagens + " mensagem(ns) de novidades + 1 resumo.");

    var primeiraMensagem = true;
    for (const grupo of grupos) {
        var destino = canalParaModulo(grupo.modulo);
        if (grupo.modulo !== "M1" && !destino) {
            console.warn("⚠️ Escala(s) nova(s) da AISP " + grupo.aisp + " (" + grupo.nome + ", módulo " + grupo.modulo + ") " +
                "encontradas, mas o canal desse módulo ainda não está configurado — pulando esse grupo " +
                "pra não vazar pro canal errado. Cadastra a variável TELEGRAM_CHAT_ID_" + grupo.modulo +
                " e essas escalas aparecem no próximo ciclo.");
            continue;
        }
        var mensagensDoGrupo = montarMensagensDoGrupo(grupo);
        for (const msg of mensagensDoGrupo) {
            if (!primeiraMensagem) await dormir(PAUSA_ENTRE_ENVIOS_MS);
            primeiraMensagem = false;
            await enviarTelegram(msg, destino);
        }
    }

    // ⚠️ CORREÇÃO 10/08/2026 (a pedido do usuário): o resumo de fim de
    // checagem ("🔎 Checagem concluída!", com a lista de todas as AISPs e os
    // totais) foi REMOVIDO. Agora o canal recebe apenas os avisos de escalas
    // novas, sem a mensagem de fechamento a cada ciclo.
    //
    // Consequência a ter em mente: as informações de diagnóstico que só
    // apareciam ali (🔴 área que falhou, 🟡 área que veio incompleta,
    // ⏭️ área que não deu tempo) deixam de ser visíveis no Telegram. Elas
    // continuam registradas no log do GitHub Actions, que é onde dá pra
    // investigar quando algo parecer estranho.
    if (novos.length === 0) {
        console.log("ℹ️ Nenhuma escala nova nessa checagem — nada a enviar.");
    } else {
        console.log("✅ " + novos.length + " escala(s) nova(s) avisada(s). Resumo final desativado a pedido do usuário.");
    }
})();
