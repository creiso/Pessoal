# QuestBoard (versão segura)

App de tarefas gamificado que lê o board do Monday, protegido por login.
Roda como um **Cloudflare Worker**. O token do Monday fica guardado só no servidor.

## Camadas de segurança

| # | Camada | O que impede |
|---|--------|--------------|
| 1 | **Nada abre sem login.** Página, JS e API só respondem com sessão válida | Estranhos verem o app ou as tarefas |
| 2 | **Senha + Cloudflare Turnstile** em cada tentativa de login | Robôs tentando adivinhar a senha |
| 3 | **Sessão em cookie** `HttpOnly`, `Secure`, `SameSite=Strict`, assinado (HMAC) e válido por 12h | Roubo da sessão por script e cookie falsificado |
| 4 | **Token do Monday como secret do Worker** | O token vazar pelo navegador, pelo código ou pelo GitHub |
| 5 | **API restrita**: só lê o board `BOARD_ID` e só marca como concluído um item desse board | Usar o app para acessar outros boards da empresa |
| 6 | **Proteção CSRF**: POST só é aceito vindo da própria origem | Outro site agir em seu nome |
| 7 | **Cabeçalhos**: CSP restrita, HSTS, bloqueio de iframe, `no-store`, `noindex` | Injeção de script, clickjacking, cache e indexação no Google |
| 8 | **Sem bibliotecas nem fontes de terceiros no app** | Código de terceiros lendo os seus dados |

Para derrubar todas as sessões de uma vez, troque o `SESSION_SECRET`.
Se o token vazar, gere outro no Monday e atualize o secret `MONDAY_TOKEN`.

## Publicar (uma vez)

### 1. Turnstile
Cloudflare → **Turnstile** → **Add widget**
- Hostnames: o endereço onde o app vai rodar (ex.: `tarefas.onioncrm.com.br` e/ou `questboard.SEU-USUARIO.workers.dev`)
- Mode: *Managed*
- Copie a **Site Key** e cole em `TURNSTILE_SITEKEY` no `wrangler.toml`. Ela é pública.
- Guarde a **Secret Key** para o passo 3.

### 2. Token do Monday
Monday → foto de perfil → **Developers** → **My access tokens** → copiar.

### 3. Deploy
No seu computador, com Node.js instalado:

```bash
cd questboard-worker
npx wrangler login
npx wrangler secret put MONDAY_TOKEN
npx wrangler secret put APP_PASSWORD
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put SESSION_SECRET
npx wrangler deploy
```

- `APP_PASSWORD`: uma frase longa (ex.: 4 ou 5 palavras).
- `SESSION_SECRET`: pelo menos 32 caracteres aleatórios. Gere com `openssl rand -base64 48`.

O app sobe em `https://questboard.SEU-USUARIO.workers.dev`.

Também dá para publicar sem instalar nada: Cloudflare → **Workers & Pages** → **Create** → **Import a repository**, com *Root directory* `questboard-worker`. Depois cadastre os 4 secrets em **Settings → Variables and Secrets**.

### 4. Domínio próprio (opcional)
Para usar `tarefas.onioncrm.com.br`, o DNS do domínio `onioncrm.com.br` precisa estar no Cloudflare (troca de nameservers no registro.br). Os registros atuais são importados, então o outro sistema continua funcionando. Depois:
- remova o CNAME `tarefas` que aponta para o GitHub;
- descomente a linha `routes` no `wrangler.toml` e rode `npx wrangler deploy` de novo.

## Desenvolvimento local

Crie um arquivo `.dev.vars`, que não vai para o git:
```
MONDAY_TOKEN=...
APP_PASSWORD=teste
SESSION_SECRET=uma-string-aleatoria-com-mais-de-32-caracteres
TURNSTILE_SECRET=1x0000000000000000000000000000000AA
```
Use a site key de teste `1x00000000000000000000AA` e rode `npx wrangler dev`.
