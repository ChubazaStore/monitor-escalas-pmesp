// ─────────────────────────────────────────────────────────────────────────────
// Monitor de Escalas — ATIVIDADE DELEGADA (M1, M3, M5)
// Só a configuração deste módulo. Toda a lógica (login, pesquisa, paginação,
// disjuntor, entrega no Telegram) fica no monitor_comum.js, que é o MESMO
// código usado pelo DEJEM. Workflow: .github/workflows/monitorar.yml
// ─────────────────────────────────────────────────────────────────────────────
const path = require("path");

// Canal do Telegram de cada módulo (o M1 é o padrão).
const CANAL_POR_MODULO = {
    M1: process.env.TELEGRAM_CHAT_ID,
    M5: process.env.TELEGRAM_CHAT_ID_M5,
    M3: process.env.TELEGRAM_CHAT_ID_M3
};

// Todas as áreas da Atividade Delegada (mesmos códigos do robô Tampermonkey).
// Se a variável de repositório PMESP_AISP estiver definida, ela substitui esta
// lista (só os códigos, separados por vírgula).
const AREAS = [
    { nome: "25 de Março", aisp: "85760", modulo: "M1" },
    { nome: "Florêncio de Abreu", aisp: "85759", modulo: "M1" },
    { nome: "José Paulino", aisp: "85758", modulo: "M1" },
    { nome: "Triângulo Histórico", aisp: "85757", modulo: "M1" },
    { nome: "Paulista", aisp: "85756", modulo: "M1" },
    { nome: "Centro Novo", aisp: "85755", modulo: "M1" },
    { nome: "Liberdade", aisp: "85754", modulo: "M1" },
    { nome: "Roosevelt", aisp: "85753", modulo: "M1" },
    { nome: "Sé", aisp: "85752", modulo: "M1" },
    { nome: "Marechal Deodoro", aisp: "85751", modulo: "M1" },
    { nome: "Santa Casa", aisp: "85750", modulo: "M1" },
    { nome: "Cambuci", aisp: "85749", modulo: "M1" },
    { nome: "Santa Ifigênia", aisp: "85748", modulo: "M1" },
    { nome: "Volante Cenas Abertas de Uso", aisp: "85745", modulo: "M1" },
    { nome: "Oriente", aisp: "85744", modulo: "M1" },
    { nome: "Concórdia", aisp: "85743", modulo: "M1" },
    { nome: "Brás", aisp: "85742", modulo: "M1" },
    { nome: "Feira da Madrugada", aisp: "85741", modulo: "M1" },
    // ⚠️ ADICIONADO 26/08/2026 (a pedido do usuário): 6 novas áreas do M5.
    // Rodam na MESMA sessão/login que o M1 (economiza tempo, evita logar
    // duas vezes) — só a notificação é que vai pra um canal do Telegram
    // separado, via o campo "modulo" abaixo (ver notificar.js).
    { nome: "Carlos Caldeira Filho", aisp: "85697", modulo: "M5" },
    { nome: "12 de Outubro", aisp: "85859", modulo: "M5" },
    { nome: "Cardeal/Batata/Teodoro Sampaio", aisp: "85860", modulo: "M5" },
    { nome: "Barra Funda", aisp: "85861", modulo: "M5" },
    { nome: "Oscar Freire / Clínicas", aisp: "85862", modulo: "M5" },
    { nome: "Butantã", aisp: "85864", modulo: "M5" },
    // ⚠️ ADICIONADO 27/08/2026 (a pedido do usuário): 9 novas áreas do M3.
    // Mesmo esquema do M5 — roda na mesma sessão/login, notificação vai
    // pra um canal separado (ver notificar.js).
    { nome: "Guapira", aisp: "85717", modulo: "M3" },
    { nome: "Parapuã", aisp: "85718", modulo: "M3" },
    { nome: "Voluntários da Pátria", aisp: "85719", modulo: "M3" },
    { nome: "Tietê / Santana", aisp: "85720", modulo: "M3" },
    { nome: "Tucuruvi", aisp: "85768", modulo: "M3" },
    { nome: "Itaberaba", aisp: "85772", modulo: "M3" },
    { nome: "São Gonçalo", aisp: "85773", modulo: "M3" },
    { nome: "Sezefredo Fagundes", aisp: "85775", modulo: "M3" },
    { nome: "Luiz Stamatis", aisp: "85776", modulo: "M3" }
];

require("./monitor_comum")({
    areas: AREAS,
    moduloPadrao: "M1",
    urlTela: process.env.URL_TELA_ESCALAS ||
        "http://ms.policiamilitar.sp.gov.br/chama_rotina.aspx?l+til9EMFvFgCT+SnDWWNQ==",
    seenPath: path.join(__dirname, "seen.json"),
    fila: {
        token: process.env.TELEGRAM_BOT_TOKEN,
        destinoDe: function (item) { return CANAL_POR_MODULO[item.modulo || "M1"]; },
        canalDe: function (item) { return item.modulo || "M1"; }
    }
});
