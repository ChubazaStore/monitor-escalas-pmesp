// ─────────────────────────────────────────────────────────────────────────────
// notificar_dejem.js — rede de segurança do fim do run do DEJEM (bot e canal
// próprios). Mesma lógica do notificar.js: entrega o que estiver PENDENTE no
// seen_dejem.json usando o entrega.js (código único, 05/12/2026).
// ─────────────────────────────────────────────────────────────────────────────
const path = require("path");
const { criarFila } = require("./entrega");

(async function main() {
    var fila = criarFila({
        arquivo: path.join(__dirname, "seen_dejem.json"),
        token: process.env.TELEGRAM_BOT_TOKEN_DEJEM,
        destinoDe: function () { return process.env.TELEGRAM_CHAT_ID_DEJEM; },
        canalDe: function () { return "DEJEM"; }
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
