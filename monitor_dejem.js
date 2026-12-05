// ─────────────────────────────────────────────────────────────────────────────
// Monitor de Escalas — DEJEM (estações de metrô/trem)
// Só a configuração deste módulo. Toda a lógica fica no monitor_comum.js, que é
// o MESMO código usado pela Atividade Delegada. Bot e canal do Telegram são
// próprios do DEJEM. Workflow: .github/workflows/monitorar_dejem.yml
// ─────────────────────────────────────────────────────────────────────────────
const path = require("path");

// As estações do DEJEM (confirmadas no dropdown real da tela).
// Se a variável PMESP_AISP_DEJEM estiver definida no repositório, o workflow a
// passa como PMESP_AISP e ela substitui esta lista.
const AREAS = [
    // CPA/M-1
    { nome: "Estação Armênia", aisp: "84760" },
    { nome: "Estação Luz", aisp: "84761" },
    { nome: "Estação São Bento", aisp: "84762" },
    { nome: "Estação Marechal Deodoro", aisp: "84768" },
    { nome: "Estação Santa Cecília", aisp: "84769" },
    { nome: "Estação República", aisp: "84770" },
    { nome: "Estação Anhangabaú", aisp: "84771" },
    { nome: "Estação Sé", aisp: "84772" },
    { nome: "Estação Pedro II", aisp: "84773" },
    { nome: "Estação Brás", aisp: "84774" },
    { nome: "Estação Belém", aisp: "84776" },
    { nome: "Estação Trianon MASP", aisp: "84787" },
    { nome: "Estação Liberdade", aisp: "85430" },
    { nome: "Estação Paraíso", aisp: "85431" },
    // CPA/M-3
    { nome: "Estação Tucuruvi", aisp: "84756" },
    { nome: "Estação Santana", aisp: "84757" },
    { nome: "Estação Carandiru", aisp: "84758" },
    { nome: "Estação Portuguesa Tietê", aisp: "84759" },
    // CPA/M-5
    { nome: "Estação Barra Funda", aisp: "84767" },
    // CPA/M-11
    { nome: "Estação Tatuapé", aisp: "84777" },
    { nome: "Estação Carrão", aisp: "84778" },
    { nome: "Estação Penha", aisp: "84779" },
    { nome: "Estação Guilhermina Esperança", aisp: "84781" },
    { nome: "Estação Vila Prudente", aisp: "84791" }
];

require("./monitor_comum")({
    areas: AREAS,
    moduloPadrao: "DEJEM",
    urlTela: process.env.URL_TELA_ESCALAS_DEJEM ||
        "http://ms.policiamilitar.sp.gov.br/chama_rotina.aspx?49BwUVQ1O1SnMvegsHKLdw==",
    seenPath: path.join(__dirname, "seen_dejem.json"),
    fila: {
        token: process.env.TELEGRAM_BOT_TOKEN_DEJEM,
        destinoDe: function () { return process.env.TELEGRAM_CHAT_ID_DEJEM; },
        canalDe: function () { return "DEJEM"; }
    }
});
