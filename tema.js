// Alternância entre modo claro e modo escuro.
// Sem escolha salva, segue a preferência do sistema operacional.
(function () {
  const raiz = document.documentElement;
  const botao = document.getElementById('btn-tema');
  if (!botao) return;
  const texto = botao.querySelector('.btn-tema-texto');
  const mq = window.matchMedia('(prefers-color-scheme: dark)');

  const temaAtual = () => raiz.dataset.theme || (mq.matches ? 'dark' : 'light');

  function atualizarBotao() {
    const escuro = temaAtual() === 'dark';
    botao.classList.toggle('escuro', escuro);
    const rotulo = escuro ? 'Modo claro' : 'Modo escuro';
    texto.textContent = rotulo;
    botao.setAttribute('aria-label', 'Ativar ' + rotulo.toLowerCase());
    botao.title = 'Ativar ' + rotulo.toLowerCase();
  }

  botao.addEventListener('click', () => {
    const novo = temaAtual() === 'dark' ? 'light' : 'dark';
    raiz.dataset.theme = novo;
    try { localStorage.setItem('tema', novo === 'dark' ? 'escuro' : 'claro'); } catch (e) {}
    atualizarBotao();
  });

  mq.addEventListener?.('change', atualizarBotao);
  atualizarBotao();
})();
