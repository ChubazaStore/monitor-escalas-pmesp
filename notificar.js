// ─────────────────────────────────────────────────────────────────────────────
// notificar.js — rede de segurança do fim do run da DELEGADA (roda DEPOIS que a
// VPN foi desconectada, com a internet normal do GitHub).
//
// 05/12/2026: reescrito pra usar o entrega.js (código único). Não lê mais uma
// lista separada de "falhas": a fonte da verdade é o próprio seen.json. Tudo
// que lá estiver PENDENTE (ainda sem confirmação do Telegram) é entregue aqui,
// com a mesma regra do monitor: só marca como enviada com a confirmação do
// Telegram, e confere no canal antes de reenviar um envio incerto. Assim
// nenhuma escala se perde e nenhuma é repetida.
// ─────────────────────────────────────────────────────────────────────────────
const path = require("path");
const { criarFila } = require("./entrega");

const CANAL_POR_MODULO = {
    M1: process.env.TELEGRAM_CHAT_ID,
    M5: process.env.TELEGRAM_CHAT_ID_M5,
    M3: process.env.TELEGRAM_CHAT_ID_M3
};

(async function main() {
    var fila = criarFila({
        arquivo: path.join(__dirname, "seen.json"),
        token: process.env.TELEGRAM_BOT_TOKEN,
        destinoDe: function (item) { return CANAL_POR_MODULO[item.modulo || "M1"]; },
        canalDe: function (item) { return item.modulo || "M1"; }
    }).carregar();

    if (fila.totalPendentes() === 0) {
        console.log("ℹ️ Nenhuma escala pendente — tudo que foi localizado já está confirmado no canal.");
        fila.salvar();
        return;
    }
    var r = await fila.entregarPendentes();
    fila.publicarNoGithub();
    console.log("✅ Fim: " + r.enviadas + " escala(s) confirmadas agora; " + r.pendentes + " ainda pendente(s) (saem no próximo run).");
})();
