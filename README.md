# Buscador de Atas de Registro de Preço (PNCP)

Site estático que busca **atas de registro de preço** direto na API pública do
[PNCP](https://pncp.gov.br), com:

- busca por palavra-chave, UF e situação (vigentes / todas);
- **filtro de valor mínimo e máximo**;
- **valor visível** em cada ata;
- **botão "Baixar PDF"** que baixa o documento da ata publicado no PNCP;
- link para a página oficial da ata e URL compartilhável com os filtros.

Não há servidor/back-end: o navegador chama a API do PNCP diretamente (ela libera CORS).

## Arquivos

| Arquivo        | Função                                         |
|----------------|------------------------------------------------|
| `index.html`   | Página                                         |
| `styles.css`   | Visual (responsivo, funciona no celular)       |
| `app.js`       | Integração com a API do PNCP, filtros e PDF    |
| `tema.js`      | Alternância entre modo claro e modo escuro     |
| `servidor.ps1` | Servidor local opcional para testes no Windows |

## Rodar localmente

Abra o `index.html` no navegador, ou rode o servidor local:

```powershell
powershell -ExecutionPolicy Bypass -File .\servidor.ps1
```

e acesse http://localhost:8765.

## Publicar na internet

Como são só 3 arquivos estáticos, qualquer hospedagem serve.

### GitHub Pages (gratuito)

1. Crie um repositório **público** e **vazio** em https://github.com/new
   (sem README, sem .gitignore, sem licença), por exemplo `buscador-de-atas`.
2. Nesta pasta, ligue o repositório local ao GitHub e envie
   (troque `SEU-USUARIO` pelo seu usuário do GitHub):

   ```powershell
   git remote add origin https://github.com/SEU-USUARIO/buscador-de-atas.git
   git push -u origin main
   ```

   Na primeira vez o Git abre o navegador para você entrar na sua conta do GitHub.
3. No repositório, vá em **Settings → Pages**, em *Source* escolha **Deploy from a branch**,
   branch **main**, pasta **/ (root)**, e clique em **Save**.
4. Em 1–2 minutos o site fica no ar em `https://SEU-USUARIO.github.io/buscador-de-atas/`.

Para atualizar o site depois: `git add -A`, `git commit -m "mensagem"` e `git push`.

O arquivo `.nojekyll` faz o GitHub servir os arquivos como estão, sem processamento.

### Outras opções

- **Netlify Drop**: arraste a pasta em https://app.netlify.com/drop.
- **Vercel / Cloudflare Pages / hospedagem própria (Apache, Nginx, IIS)**: copie
  `index.html`, `styles.css`, `app.js` e `tema.js` para a pasta pública.

## Como o valor é obtido

O PNCP não publica um campo de valor para cada ata. O site consulta a contratação
(licitação) que originou a ata e exibe:

1. o **valor total homologado** (`valorTotalHomologado`), quando existe;
2. senão, o **valor total estimado** (`valorTotalEstimado`), destacado em amarelo.

Quando uma licitação gera várias atas (uma por fornecedor), o valor mostrado é o total
da licitação. O filtro de valor mínimo/máximo usa esse mesmo valor.

## Endpoints usados

- Busca: `GET https://pncp.gov.br/api/search/?tipos_documento=ata&q=...&status=vigente&ufs=SP&pagina=1&tam_pagina=50`
- Valor: `GET https://pncp.gov.br/api/consulta/v1/orgaos/{cnpj}/compras/{ano}/{sequencial}`
- Arquivos: `GET https://pncp.gov.br/api/pncp/v1/orgaos/{cnpj}/compras/{ano}/{sequencial}/atas/{sequencialAta}/arquivos`

## Limitações

- Com filtro de valor, o site analisa as atas em lotes (até 500 por clique) e vai
  mostrando as que estão na faixa; use "Carregar mais" / "Continuar procurando" para seguir.
- A busca do PNCP só pagina até 10.000 resultados por consulta; use palavra-chave e UF para refinar.
