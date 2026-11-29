// ─────────────────────────────────────────────────────────────────────────
// Montagem das mensagens de "escalas novas" do Telegram — CÓDIGO ÚNICO usado por
// monitor.js, monitor_dejem.js, notificar.js e notificar_dejem.js.
// (UNIFICADO 28/11/2026: antes havia 4 cópias idênticas; qualquer mudança de
// formato precisava ser repetida nos 4 arquivos, senão o texto saía diferente
// conforme o caminho do envio.)
//
// "montarMensagensDoGrupo(grupo)" recebe { nome, aisp, itens[] } e devolve a
// lista de mensagens (HTML). A lista também traz .itensPorMensagem: quais
// escalas foram em cada mensagem (o monitor usa pra só reenviar as que falharam).
// ─────────────────────────────────────────────────────────────────────────

var LIMITE_SEGURO_CARACTERES = 3800;

function abreviarAno(data) {
    return String(data).replace(/\/\d{2}(\d{2})$/, "/$1");
}

function formatarLinhaEscala(n) {
    return "📅 " + abreviarAno(n.data) + " 🆔 " + n.escalaId + " 🕐 " + n.horaIni + " x " + n.horaFim + "\n" +
        "👥 Vagas: <b>" + (n.efetivoTotal || "?") + "</b>  |  Inscritos: " + (n.inscritos || "?") + "\n" +
        "⏳ Limite Inscrição: " + (n.dataLimite || "?");
}

function montarMensagensDoGrupo(grupo) {
    var mensagens = [];
    var rodape = "\n\nMonitoramento em tempo real. Garanta sua inscrição utilizando o nosso robô: " +
        "<a href=\"http://intranet.policiamilitar.sp.gov.br/\">saiba mais</a>.";
    var partesTotal = 1;
    (function calcularPartes() {
        var tamanhoAtual = 0;
        var partes = 1;
        grupo.itens.forEach(function (n) {
            var linha = formatarLinhaEscala(n) + "\n\n";
            if (tamanhoAtual + linha.length > LIMITE_SEGURO_CARACTERES) { partes++; tamanhoAtual = 0; }
            tamanhoAtual += linha.length;
        });
        partesTotal = partes;
    })();

    var parteAtual = 1;
    var linhasAtuais = [];
    var itensNaParte = 0;
    var itensDaParteAtual = [];
    var itensPorMensagem = [];
    function fecharParte() {
        var cabecalho = "<b>" + itensNaParte + " escala(s) nova(s)</b>\n" +
            "<b>" + grupo.nome + " (AISP " + grupo.aisp + ")" +
            (partesTotal > 1 ? " (parte " + parteAtual + " | " + partesTotal + ")" : "") +
            "</b>\n\n";
        mensagens.push(cabecalho + linhasAtuais.join("\n\n") + rodape);
        itensPorMensagem.push(itensDaParteAtual);
        itensDaParteAtual = [];
        parteAtual++;
        linhasAtuais = [];
        itensNaParte = 0;
    }

    var tamanhoAcumulado = 0;
    grupo.itens.forEach(function (n) {
        var linha = formatarLinhaEscala(n);
        if (tamanhoAcumulado + linha.length + 2 > LIMITE_SEGURO_CARACTERES && linhasAtuais.length > 0) {
            fecharParte();
            tamanhoAcumulado = 0;
        }
        linhasAtuais.push(linha);
        itensDaParteAtual.push(n);
        itensNaParte++;
        tamanhoAcumulado += linha.length + 2;
    });
    if (linhasAtuais.length > 0) fecharParte();

    mensagens.itensPorMensagem = itensPorMensagem;
    return mensagens;
}

module.exports = { abreviarAno, formatarLinhaEscala, montarMensagensDoGrupo };
