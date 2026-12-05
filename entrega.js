// ─────────────────────────────────────────────────────────────────────────────
// entrega.js — CÓDIGO ÚNICO de envio das escalas ao Telegram (05/12/2026)
// Usado por monitor.js, notificar.js, monitor_dejem.js e notificar_dejem.js.
//
// POR QUE EXISTE: em 03/12/2026 (run DELEGADA #6035) o envio das 21 escalas da
// Volante Cenas Abertas de Uso estourou o tempo do curl (código 28). O código
// antigo "achou" que talvez tivesse ido, marcou como avisada e nunca mais
// tentou: as escalas não chegaram ao grupo. O contrário (repetir sempre)
// duplicaria mensagens. O robô ADIVINHAVA. Agora ele CONFERE.
//
// REGRAS:
//  1. Escala nova entra como PENDENTE no seen.json (com data/hora em que foi
//     localizada). Só vira ENVIADA quando o Telegram responde ok e devolve o
//     número da mensagem, que fica gravado como prova.
//  2. Erro em que a mensagem com certeza NÃO saiu (sem conexão, recusa do
//     Telegram): continua pendente e tenta de novo.
//  3. Envio INCERTO (tempo esgotado, conexão caiu no meio, erro 5xx): antes
//     de reenviar, o robô CONFERE no próprio canal, sem postar nada. As
//     mensagens do canal têm números em sequência e o robô guarda o número da
//     última que enviou. Ele pede ao Telegram para "editar" as mensagens
//     seguintes com o MESMO texto exato da que ficou em dúvida:
//       - "a mensagem não mudou"  → é a nossa, já está no canal: NÃO reenvia;
//       - "não existe"            → não chegou: reenvia;
//       - "não pode ser editada"  → é de outra pessoa: pula.
//     Funciona com "Restringir Salvar Conteúdo" ligado e não aparece no grupo.
//     Segurança: só confere assim se o bot NÃO tiver a permissão "Editar
//     mensagens de outros" no canal (o robô verifica isso sozinho). Com essa
//     permissão ligada, não confere (para nunca alterar post de ninguém) e
//     reenvia: nunca perde, mas pode repetir.
//     Não conseguiu conferir (Telegram fora do ar): continua pendente e
//     confere no próximo envio. Nada é reenviado às cegas.
//  4. Toda checagem começa entregando as pendentes. Se um run cair no meio,
//     o próximo termina o serviço, sem perder e sem duplicar.
// ─────────────────────────────────────────────────────────────────────────────
const fs = require("fs");
const path = require("path");
const { execFile, execFileSync } = require("child_process");
const { montarMensagensDoGrupo } = require("./mensagens");

const API_BASE = process.env.TELEGRAM_API_BASE || "https://api.telegram.org"; // trocado só nos testes
const TEMPO_ENVIO_MS = Number(process.env.ENTREGA_TEMPO_ENVIO_MS || 30000);
const TEMPO_CONSULTA_MS = Number(process.env.ENTREGA_TEMPO_CONSULTA_MS || 20000);
const ESPERA_ANTES_DE_CONFERIR_MS = Number(process.env.ENTREGA_ESPERA_CONFERIR_MS || 10000);
const PAUSA_ENTRE_ENVIOS_MS = Number(process.env.ENTREGA_PAUSA_MS || 3300);
const SUSPENDER_CANAL_MS = 3 * 60 * 1000;
const MAX_TENTATIVAS_ENVIO = 4;
const FALHAS_SEGUIDAS_PRA_PARAR_CONFERENCIA = 6;
const MAX_IDS_CONFERIDOS = 40;

function dormir(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }
function agoraIso() {
    // horário de Brasília legível no seen.json (ex: 2026-12-03 15:06:08)
    return new Date().toLocaleString("sv-SE", { timeZone: "America/Sao_Paulo" });
}

// ── Chamada à API do Telegram via curl (funciona dentro e fora da VPN) ──────
// Devolve SEMPRE um destes tipos:
//   ok          → { tipo:"ok", result }
//   recusado    → Telegram respondeu e recusou (a mensagem NÃO saiu)
//   semConexao  → nem conectou (DNS, recusa, SSL): a mensagem NÃO saiu
//   incerto     → pode ou não ter saído (tempo esgotado, queda no meio, 5xx)
function chamarApi(token, metodo, payload, tempoMs) {
    return new Promise(function (resolve) {
        var url = API_BASE + "/bot" + token + "/" + metodo;
        execFile("curl", [
            "-s", "-m", String(Math.ceil(tempoMs / 1000)),
            "-w", "\n%{http_code}",
            "-X", "POST", url,
            "-H", "Content-Type: application/json",
            "-d", JSON.stringify(payload)
        ], { timeout: tempoMs + 5000, maxBuffer: 4 * 1024 * 1024 }, function (erro, stdout) {
            if (erro) {
                var codigo = erro.code;
                // 5/6/7/35: proxy, DNS, conexão recusada, SSL — não chegou ao Telegram
                if ([5, 6, 7, 35].indexOf(codigo) !== -1) {
                    resolve({ tipo: "semConexao", motivo: "curl código " + codigo });
                } else {
                    resolve({ tipo: "incerto", motivo: erro.killed ? "curl encerrado por tempo" : "curl código " + codigo });
                }
                return;
            }
            var partes = String(stdout).split("\n");
            var http = parseInt(partes.pop(), 10);
            var corpo = {};
            try { corpo = JSON.parse(partes.join("\n")); } catch (e) { corpo = null; }
            if (corpo && corpo.ok) { resolve({ tipo: "ok", result: corpo.result }); return; }
            if (http >= 500 || !corpo) { resolve({ tipo: "incerto", motivo: "HTTP " + http }); return; }
            resolve({
                tipo: "recusado", http: http,
                descricao: corpo.description || "",
                esperar: corpo.parameters && corpo.parameters.retry_after
            });
        });
    });
}

function dataDaChave(chave) {
    var p = String(chave).split("_");
    var d = (p[1] || "").split("/");
    if (d.length !== 3) return null;
    var dt = new Date(Number(d[2]), Number(d[1]) - 1, Number(d[0]));
    return isNaN(dt.getTime()) ? null : dt;
}

// ─────────────────────────────────────────────────────────────────────────────
// criarFila(opcoes)
//   arquivo      caminho do seen.json / seen_dejem.json
//   token        token do bot
//   destinoDe    function(item) → chat_id do canal (ou falso se não configurado)
//   canalDe      function(item) → nome do canal ("M1", "M3", "DEJEM"...). Vai
//                pro seen.json no lugar do chat_id (o repositório é público).
//   converterChave function(chave) → chave no formato atual (compatibilidade)
// ─────────────────────────────────────────────────────────────────────────────
function criarFila(opcoes) {
    var arquivo = opcoes.arquivo;
    var token = opcoes.token;
    var converter = opcoes.converterChave || function (c) { return c; };
    var estado = { v: 2, canais: {}, enviadas: {}, pendentes: {} };
    var ultimoEnvioMs = 0;
    var suspensoAte = {};

    function carregar() {
        var bruto;
        try { bruto = JSON.parse(fs.readFileSync(arquivo, "utf8")); } catch (e) { bruto = null; }
        if (Array.isArray(bruto)) {
            // Formato antigo (só a lista de chaves). Tudo que estava lá já tinha
            // sido tratado como avisado: entra como enviada, sem reenviar nada.
            bruto.forEach(function (c) { estado.enviadas[converter(c)] = {}; });
            console.log("ℹ️ " + path.basename(arquivo) + " no formato antigo: convertido (" + bruto.length + " escala(s) já avisadas, nada será reenviado).");
        } else if (bruto && bruto.v === 2) {
            estado.canais = bruto.canais || {};
            estado.enviadas = bruto.enviadas || {};
            estado.pendentes = bruto.pendentes || {};
        }
        var np = Object.keys(estado.pendentes).length;
        if (np > 0) console.log("📬 " + np + " escala(s) pendente(s) de envio de checagens anteriores — vão ser entregues agora.");
        return api;
    }

    function salvar() {
        var hoje = new Date(); hoje.setHours(0, 0, 0, 0);
        // Limpeza: escala com data passada nunca mais aparece na busca.
        ["enviadas", "pendentes"].forEach(function (tipo) {
            Object.keys(estado[tipo]).forEach(function (chave) {
                var d = dataDaChave(chave);
                if (d && d < hoje) {
                    if (tipo === "pendentes") console.warn("⚠️ Escala pendente " + chave + " descartada: a data já passou.");
                    delete estado[tipo][chave];
                }
            });
        });
        var chavesEnv = Object.keys(estado.enviadas);
        if (chavesEnv.length > 3000) chavesEnv.slice(0, chavesEnv.length - 3000).forEach(function (c) { delete estado.enviadas[c]; });
        var tmp = arquivo + ".tmp";
        fs.writeFileSync(tmp, JSON.stringify(estado));
        fs.renameSync(tmp, arquivo); // troca atômica: nunca fica um arquivo pela metade
    }

    function conhecida(chave) { return !!(estado.enviadas[chave] || estado.pendentes[chave]); }

    function registrar(chave, item) {
        if (conhecida(chave)) return false;
        estado.pendentes[chave] = { localizada: agoraIso(), item: item };
        return true;
    }

    function totalPendentes() { return Object.keys(estado.pendentes).length; }

    function marcarEnviada(chave, msgId) {
        var p = estado.pendentes[chave];
        if (!p) return;
        estado.enviadas[chave] = { localizada: p.localizada, enviada: agoraIso(), msg: msgId };
        delete estado.pendentes[chave];
    }

    function canalInfo(nome) {
        if (!estado.canais[nome]) estado.canais[nome] = {};
        return estado.canais[nome];
    }
    function anotarUltimo(nome, id) {
        var c = canalInfo(nome);
        if (typeof id === "number" && (!c.ultimo || id > c.ultimo)) c.ultimo = id;
    }

    async function respeitarPausa() {
        var falta = PAUSA_ENTRE_ENVIOS_MS - (Date.now() - ultimoEnvioMs);
        if (ultimoEnvioMs && falta > 0) await dormir(falta);
        ultimoEnvioMs = Date.now();
    }

    // O bot pode editar posts de OUTROS administradores neste canal? Se puder,
    // a conferência por edição não é segura (poderia alterar o post de alguém).
    var permissaoCache = {};
    var meuId = null;
    async function podeConferirPorEdicao(nomeCanal, chatId) {
        if (permissaoCache[nomeCanal] !== undefined) return permissaoCache[nomeCanal];
        if (meuId === null) {
            var me = await chamarApi(token, "getMe", {}, TEMPO_CONSULTA_MS);
            if (me.tipo !== "ok") return "desconhecido";
            meuId = me.result.id;
        }
        var m = await chamarApi(token, "getChatMember", { chat_id: chatId, user_id: meuId }, TEMPO_CONSULTA_MS);
        if (m.tipo === "incerto" || m.tipo === "semConexao") return "desconhecido";
        var seguro = m.tipo === "ok" && m.result.can_edit_messages !== true;
        if (m.tipo === "ok" && m.result.can_edit_messages === true) {
            console.warn("⚠️ [" + nomeCanal + "] O bot tem a permissão \"Editar mensagens de outros\" neste canal. " +
                "Pra nunca alterar post de ninguém, a conferência fica desligada aqui: em envio incerto ele reenvia " +
                "(não perde, mas pode repetir). Desligue essa permissão do bot pra conferência funcionar.");
        }
        permissaoCache[nomeCanal] = seguro;
        return seguro;
    }

    // Confere no canal se a mensagem com envio incerto chegou.
    // Devolve "conferido" (achada → enviada; não achada → liberada pra
    // reenvio) ou "desconhecido" (não deu pra conferir agora; nada é
    // reenviado às cegas).
    async function conferirIncertas(nomeCanal, chatId) {
        var chaves = Object.keys(estado.pendentes).filter(function (c) {
            var p = estado.pendentes[c];
            return p.tentativa && p.tentativa.canal === nomeCanal;
        });
        if (chaves.length === 0) return "conferido";
        function liberar(motivo) {
            if (motivo) console.warn("⚠️ [" + nomeCanal + "] " + motivo + " — prioridade é não perder: vou reenviar (pode repetir 1 mensagem).");
            chaves.forEach(function (c) { if (estado.pendentes[c]) delete estado.pendentes[c].tentativa; });
            salvar();
            return "conferido";
        }
        var desde = null, textos = new Set();
        chaves.forEach(function (c) {
            var t = estado.pendentes[c].tentativa;
            if (typeof t.depoisDe === "number" && (desde === null || t.depoisDe < desde)) desde = t.depoisDe;
            textos.add(t.texto || "");
        });
        if (desde === null) return liberar("Sem número de referência pra conferir (1º envio deste canal)");
        if (textos.size !== 1 || textos.has("")) return liberar("Envio incerto sem o texto exato guardado");
        var texto = Array.from(textos)[0];

        var seguro = await podeConferirPorEdicao(nomeCanal, chatId);
        if (seguro === "desconhecido") {
            console.warn("⚠️ [" + nomeCanal + "] Não consegui conferir agora (Telegram não respondeu). As escalas continuam pendentes e serão conferidas de novo — nada é reenviado às cegas.");
            salvar();
            return "desconhecido";
        }
        if (!seguro) return liberar(null);

        console.log("🔍 [" + nomeCanal + "] Conferindo no canal se a mensagem com envio incerto chegou (mensagens depois da nº " + desde + ")...");
        var naoExistem = 0, achouEm = null;
        for (var id = desde + 1; id <= desde + MAX_IDS_CONFERIDOS && naoExistem < FALHAS_SEGUIDAS_PRA_PARAR_CONFERENCIA; id++) {
            var r = await chamarApi(token, "editMessageText", {
                chat_id: chatId, message_id: id, text: texto, parse_mode: "HTML"
            }, TEMPO_CONSULTA_MS);
            if (r.tipo === "recusado" && r.http === 429 && r.esperar) { await dormir((r.esperar + 1) * 1000); id--; continue; }
            if (r.tipo === "incerto" || r.tipo === "semConexao") {
                console.warn("⚠️ [" + nomeCanal + "] Não consegui conferir agora (" + r.motivo + "). As escalas continuam pendentes e serão conferidas de novo — nada é reenviado às cegas.");
                salvar();
                return "desconhecido";
            }
            var d = (r.descricao || "").toLowerCase();
            if (r.tipo === "recusado" && d.indexOf("not modified") !== -1) { achouEm = id; break; }   // é a nossa
            if (r.tipo === "ok") {
                // Não deveria acontecer (o bot não edita posts dos outros). Se
                // aconteceu, o texto das escalas está agora nessa mensagem.
                console.error("❌ [" + nomeCanal + "] A conferência alterou a mensagem nº " + id + " (inesperado). As escalas ficam registradas nela.");
                achouEm = id; break;
            }
            if (d.indexOf("not found") !== -1 || d.indexOf("message_id_invalid") !== -1) { naoExistem++; continue; }
            naoExistem = 0; // existe, mas é de outra pessoa ("can't be edited"): pula
        }
        if (achouEm !== null) {
            anotarUltimo(nomeCanal, achouEm);
            chaves.forEach(function (c) { marcarEnviada(c, achouEm); });
            console.log("   ✅ Conferência: a mensagem JÁ estava no canal (nº " + achouEm + ") — " + chaves.length + " escala(s) confirmadas, sem reenviar.");
            salvar();
            return "conferido";
        }
        console.log("   ✅ Conferência: a mensagem NÃO chegou — " + chaves.length + " escala(s) serão enviadas agora.");
        return liberar(null);
    }

    // Envia UMA mensagem (um grupo de escalas). true = confirmada no canal.
    async function enviarMensagem(texto, itensChaves, nomeCanal, chatId) {
        for (var tentativa = 1; tentativa <= MAX_TENTATIVAS_ENVIO; tentativa++) {
            var depoisDe = canalInfo(nomeCanal).ultimo;
            // Marca ANTES de enviar: se o processo morrer no meio, a próxima
            // checagem sabe que precisa conferir antes de reenviar.
            itensChaves.forEach(function (c) {
                if (estado.pendentes[c]) estado.pendentes[c].tentativa = { canal: nomeCanal, depoisDe: depoisDe, em: agoraIso(), texto: texto };
            });
            salvar();
            await respeitarPausa();
            var r = await chamarApi(token, "sendMessage", { chat_id: chatId, text: texto, parse_mode: "HTML" }, TEMPO_ENVIO_MS);
            if (r.tipo === "ok") {
                var msgId = r.result.message_id;
                anotarUltimo(nomeCanal, msgId);
                itensChaves.forEach(function (c) { marcarEnviada(c, msgId); });
                salvar();
                return true;
            }
            if (r.tipo === "recusado" && r.http === 429 && r.esperar) {
                limparTentativa(itensChaves);
                console.warn("⏳ Telegram pediu pra esperar " + r.esperar + "s...");
                await dormir((r.esperar + 1) * 1000);
                continue;
            }
            if (r.tipo === "semConexao") {
                limparTentativa(itensChaves);
                console.warn("⚠️ [" + nomeCanal + "] Sem conexão com o Telegram (" + r.motivo + ") — a mensagem não saiu. Tentativa " + tentativa + "/" + MAX_TENTATIVAS_ENVIO + ".");
                await dormir(3000 * tentativa);
                continue;
            }
            if (r.tipo === "recusado") {
                limparTentativa(itensChaves);
                console.error("❌ [" + nomeCanal + "] Telegram recusou a mensagem (" + r.http + " " + r.descricao + ") — fica pendente pra próxima checagem.");
                return false;
            }
            // Incerto: confere no canal antes de qualquer reenvio.
            console.warn("⚠️ [" + nomeCanal + "] Envio incerto (" + r.motivo + "). Vou conferir no canal antes de reenviar.");
            await dormir(ESPERA_ANTES_DE_CONFERIR_MS);
            var conf = await conferirIncertas(nomeCanal, chatId);
            if (conf === "desconhecido") return false;
            var faltam = itensChaves.filter(function (c) { return !!estado.pendentes[c]; });
            if (faltam.length === 0) return true; // tinha chegado: não reenvia
            itensChaves = faltam;
            // não chegou: o laço reenvia
        }
        console.error("❌ [" + nomeCanal + "] Não consegui confirmar o envio depois de " + MAX_TENTATIVAS_ENVIO + " tentativas — fica pendente pra próxima checagem.");
        return false;
    }

    function limparTentativa(chaves) {
        chaves.forEach(function (c) { if (estado.pendentes[c]) delete estado.pendentes[c].tentativa; });
        salvar();
    }

    // Entrega TODAS as pendentes (as novas e as que sobraram de antes),
    // agrupadas por área, na ordem em que foram localizadas.
    async function entregarPendentes() {
        var chaves = Object.keys(estado.pendentes);
        if (chaves.length === 0) return { enviadas: 0, pendentes: 0 };
        var porArea = new Map();
        chaves.forEach(function (c) {
            var it = estado.pendentes[c].item;
            var k = it.aisp;
            if (!porArea.has(k)) porArea.set(k, { nome: it.nome, aisp: it.aisp, modulo: it.modulo, itens: [], chaves: [] });
            porArea.get(k).itens.push(it);
            porArea.get(k).chaves.push(c);
        });
        var enviadas = 0;
        var canaisConferidos = {};
        for (const grupo of porArea.values()) {
            var item0 = grupo.itens[0];
            var chatId = opcoes.destinoDe(item0);
            var nomeCanal = opcoes.canalDe(item0);
            if (!chatId) {
                console.warn("⚠️ Canal " + nomeCanal + " não configurado — " + grupo.itens.length + " escala(s) da AISP " + grupo.aisp + " ficam pendentes até configurar.");
                continue;
            }
            if (suspensoAte[nomeCanal] && Date.now() < suspensoAte[nomeCanal]) continue;
            if (!canaisConferidos[nomeCanal]) {
                // Antes de enviar qualquer coisa nesse canal, resolve as incertas de antes.
                var conf = await conferirIncertas(nomeCanal, chatId);
                if (conf === "desconhecido") { suspensoAte[nomeCanal] = Date.now() + SUSPENDER_CANAL_MS; continue; }
                canaisConferidos[nomeCanal] = true;
            }
            var ainda = grupo.chaves.filter(function (c) { return !!estado.pendentes[c]; });
            if (ainda.length === 0) continue;
            var g = { nome: grupo.nome, aisp: grupo.aisp, modulo: grupo.modulo, itens: ainda.map(function (c) { return estado.pendentes[c].item; }) };
            var chavePorItem = new Map();
            ainda.forEach(function (c) { chavePorItem.set(estado.pendentes[c].item, c); });
            var mensagens = montarMensagensDoGrupo(g);
            for (var i = 0; i < mensagens.length; i++) {
                var chavesMsg = mensagens.itensPorMensagem[i].map(function (it) { return chavePorItem.get(it); });
                var ok = await enviarMensagem(mensagens[i], chavesMsg, nomeCanal, chatId);
                if (ok) {
                    enviadas += chavesMsg.length;
                } else {
                    suspensoAte[nomeCanal] = Date.now() + SUSPENDER_CANAL_MS;
                    break;
                }
            }
            if (!(suspensoAte[nomeCanal] && Date.now() < suspensoAte[nomeCanal])) {
                console.log("   📨 " + ainda.length + " escala(s) da AISP " + grupo.aisp + " (" + grupo.nome + ") confirmadas no canal " + nomeCanal + ".");
            }
        }
        salvar();
        var resto = totalPendentes();
        if (resto > 0) console.warn("⚠️ " + resto + " escala(s) continuam pendentes — serão entregues na próxima tentativa (nada se perde).");
        return { enviadas: enviadas, pendentes: resto };
    }

    // Grava o seen no GitHub na hora (mesma regra de antes: se falhar, o
    // passo final do workflow tenta de novo).
    function publicarNoGithub() {
        salvar();
        if (process.env.GITHUB_ACTIONS !== "true") return true;
        var ramo = process.env.GITHUB_REF_NAME || "main";
        var arq = path.basename(arquivo);
        var dir = path.dirname(arquivo);
        var git = function (args) { return execFileSync("git", args, { cwd: dir, timeout: 30000, stdio: "pipe" }); };
        try {
            git(["add", arq]);
            try { git(["diff", "--cached", "--quiet"]); return true; } catch (e) { /* tem mudança */ }
            git(["-c", "user.name=monitor-escalas-bot", "-c", "user.email=actions@users.noreply.github.com",
                "commit", "-m", "Atualiza " + arq + " em tempo real [skip ci]"]);
            for (var t = 1; t <= 3; t++) {
                try {
                    git(["pull", "--rebase", "origin", ramo]);
                    git(["push", "origin", "HEAD:" + ramo]);
                    console.log("   💾 " + arq + " gravado no GitHub.");
                    return true;
                } catch (e) {
                    try { git(["rebase", "--abort"]); } catch (e2) { /* nada */ }
                    if (t === 3) throw e;
                    execFileSync("sleep", [String(3 * t)]);
                }
            }
        } catch (e) {
            console.warn("⚠️ Não consegui gravar " + arq + " no GitHub agora (" + String(e.message).split("\n")[0] + ") — o passo final do workflow tenta de novo.");
            return false;
        }
        return true;
    }

    var api = {
        carregar: carregar, salvar: salvar, conhecida: conhecida, registrar: registrar,
        entregarPendentes: entregarPendentes, publicarNoGithub: publicarNoGithub,
        totalPendentes: totalPendentes, _estado: function () { return estado; }
    };
    return api;
}

module.exports = { criarFila: criarFila, chamarApi: chamarApi };
