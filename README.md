# FMail

FMail é um serviço pequeno de envio de e-mail executado em Cloudflare Workers. Ele expõe a mesma interface de envio por Service Binding RPC e, opcionalmente, por HTTP multipart autenticado com Cloudflare Access. O envio usa uma cadeia ordenada de provedores, com AWS SES como primeiro provedor e Cloudflare Email Service como alternativa.

> **Estado atual:** implementação inicial concluída. O Worker, os adaptadores de provedor, o D1, as migrações e os testes offline estão no repositório. Os Workers de staging e produção, os bancos D1 e os segredos estão provisionados; o envio em produção ainda depende de verificação com envio controlado e das revisões de segurança e privacidade.

## Objetivo

- Enviar até 300 e-mails bem-sucedidos por mês em produção, com limite por ambiente.
- Priorizar AWS SES em produção.
- Manter Cloudflare Email Service desabilitado em produção inicialmente.
- Validar remetente, destinatário, domínio, conteúdo e anexos antes do envio.
- Evitar duplicidade em retries e timeouts.
- Registrar metadados mínimos de envio em D1 por seis meses.
- Não armazenar corpo, assunto, anexos ou endereços em texto claro.

## Arquitetura

```text
Chamador autorizado
   ├─ Service Binding RPC ──────────────► origem = internal
   └─ HTTP multipart + Cloudflare Access ► origem = http + usuário
                         │
                         ▼
                  Worker FMail
                         │
             normalização e validação
                         │
            reserva de cota e idempotência em D1
                         │
                   AWS SES
                         │ falha definitiva
              Cloudflare Email Service
                         │
                 registro do resultado
```

O Worker não possui rota pública por padrão. Staging e produção na nuvem mantêm o HTTP desabilitado; habilite apenas atrás do Cloudflare Access com `HTTP_API_ENABLED=true`. O `mise run dev-staging` local usa um bypass explícito, restrito ao ambiente local.

## Ambientes

Cada perfil tem recursos, credenciais e cota independentes.

| Perfil   | Wrangler           | Worker             | D1                 | Cota | HTTP                         |
| -------- | ------------------ | ------------------ | ------------------ | ---- | ---------------------------- |
| Local    | top-level          | `fmail`            | `fmail` (local)    | 300  | desabilitado                 |
| Staging  | `--env staging`    | `fmail-staging`    | `fmail-staging`    | 20   | desabilitado (local: bypass) |
| Produção | `--env production` | `fmail-production` | `fmail-production` | 300  | desabilitado                 |

O staging não possui allowlist de destinatários (`ALLOWED_RECIPIENTS` vazio) nem restrição de destino no binding `send_email`; qualquer destinatário válido é aceito, limitado pela cota de 20 envios. A allowlist de remetentes é aplicada pelo secret `ALLOWED_SENDERS`. A receita completa está em [`docs/deployment.md`](docs/deployment.md).

## Contrato de envio

Os campos abaixo são compartilhados entre RPC e HTTP. O contrato compartilhado está em [`docs/api-contract.md`](docs/api-contract.md); o contrato RPC via Service Binding está em [`docs/rpc-contract.md`](docs/rpc-contract.md).

| Campo             | Obrigatório | Descrição                                    |
| ----------------- | ----------- | -------------------------------------------- |
| `idempotencyKey`  | Sim         | Chave opaca para evitar envio duplicado.     |
| `from`            | Sim         | Remetente permitido e verificado.            |
| `fromDisplayName` | Não         | Nome exibido no e-mail.                      |
| `to`              | Sim         | Um destinatário no escopo inicial.           |
| `subject`         | Sim         | Assunto do e-mail.                           |
| `content`         | Condicional | Corpo em texto simples ou HTML; uma fonte.   |
| `template`        | Condicional | Template inline com variáveis `{{key}}`.     |
| `templateId`      | Condicional | ID de template Liquid armazenado; com dados. |
| `templateData`    | Condicional | Objeto JSON; formato depende da fonte.       |
| `contentType`     | Sim         | `text/plain` ou `text/html`.                 |
| `attachment`      | Não         | Um anexo binário limitado.                   |

Envie exatamente uma fonte de corpo: `content`, um `template` inline com
`templateData` de strings, ou um `templateId` armazenado com `templateData` JSON
aninhado. No HTTP, `templateData` é uma parte de texto contendo um objeto JSON.
Templates armazenados são registros Liquid administrados no D1 e suportam
condicionais, loops e statements; a tag/filtro `raw` e filtros de data/aleatórios
são rejeitados. Variáveis ausentes, placeholders inline malformados e IDs
desconhecidos falham antes do hash e do envio.

O limite máximo de mensagem decodificada, incluindo anexo, é **20 MB** (`20_000_000` bytes). O AWS SES tem limite próprio de 10 MB; mensagens acima disso podem ser recusadas pelo SES e seguir para a Cloudflare, se ela estiver habilitada.

## Validações antes do envio

- Sintaxe de remetente e destinatário com biblioteca compatível com Workers.
- Normalização de domínio em minúsculas.
- Consulta MX do domínio de destino.
- Consulta de listas de supressão conhecidas dos provedores.
- Bloqueio de cabeçalhos com CR/LF, nomes de arquivo inseguros e tipos MIME perigosos.
- Exatamente uma fonte de corpo; templates devem resolver, templates armazenados devem corresponder ao `contentType` e valores HTML inseridos são escapados.
- Limite de tamanho total e por anexo.
- Remetente restrito às identidades configuradas.

Falhas de consulta de supressão resultam em status `ERROR` e não prosseguem para envio. Não há processamento de bounce pós-envio nesta versão.

## Provedores, cadeia e cotas

- Ordem padrão: `aws,cloudflare`.
- Produção inicial: AWS habilitado; Cloudflare desabilitado.
- Divisão de cota padrão: AWS `2/3` e Cloudflare `1/3`, expressa como pesos `2` e `1`.
- A cota é por ambiente: 300 envios **bem-sucedidos** por mês em produção e 20 em staging.
- Apenas envios bem-sucedidos consomem cota.
- Falhas definitivas liberam a reserva.
- Resultados ambíguos permanecem como `UNKNOWN` e mantêm uma reserva temporária até reconciliação; não contam como sucesso.
- Um timeout nunca aciona o próximo provedor automaticamente.
- Reutilizar a mesma `idempotencyKey` retorna o resultado existente e nunca reenvia.
- Reutilizar a chave com conteúdo diferente é rejeitado com `IDEMPOTENCY_CONFLICT`.

## Dados e retenção

O D1 armazena apenas metadados operacionais:

- identificadores opacos de envio e tentativa;
- HMAC do endereço de remetente e destinatário;
- domínio normalizado em texto claro;
- HMAC da identidade do usuário HTTP;
- provedor, status, código de erro limitado e timestamps;
- período e estado da reserva de cota.

Não são armazenados corpo, assunto, anexos, endereços em texto claro, credenciais ou respostas brutas dos provedores. Os registros são removidos após **seis meses** pela rotina de retenção executada pelo Cron Trigger.

## Segurança

- Credenciais AWS, chave HMAC e token da API Cloudflare são secrets do Worker, nunca variáveis públicas, código, D1 ou logs.
- O HTTP exige Cloudflare Access e validação de issuer, audience, assinatura e expiração do JWT.
- O RPC depende de Service Binding e da restrição de bindings no ambiente Cloudflare.
- Logs contêm somente ID opaco, origem, provedor, status e código de erro limitado.
- Dados de teste são sintéticos.

Aspectos de base legal, transferência internacional, retenção de provedores, backups e direitos dos titulares ainda precisam de revisão de privacidade antes de produção.

## Estrutura do repositório

```text
.
├── mise.toml
├── .env.example
├── README.md
├── README.en.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.mjs
├── .prettierrc.json
├── wrangler.jsonc.example
├── migrations/0001_initial.sql
├── openapi.yaml
├── src/
│   ├── index.ts
│   ├── config.ts
│   ├── env.ts
│   ├── app/
│   ├── domain/
│   ├── http/
│   ├── mx/
│   ├── providers/
│   ├── storage/
│   └── types/
├── test/
└── docs/
```

## Template HTML de exemplo

O modelo genérico em `templates/template.html.example` é um exemplo estático com variáveis
`{{...}}`. O FMail consegue renderizá-lo quando o conteúdo é enviado como `template`, com um
`templateData` correspondente. O arquivo não é lido automaticamente em tempo de execução. Para
gerar `templates/template.min.html.example`, execute
`yarn run minify:html -- templates/template.html.example templates/template.min.html.example`.
O comando `yarn run check:html-template` verifica se a versão minificada está sincronizada com a
fonte e já faz parte de `yarn run check`.

Para `text/html`, o FMail escapa apenas os valores substituídos; ele não sanitiza o template.
Use um template confiável, valide valores de URL como `{{link}}` (por exemplo, exigindo HTTPS) e
não coloque variáveis em scripts, CSS ou event handlers assumindo que são seguras. Para
`text/plain`, os valores são inseridos literalmente.

## Desenvolvimento local

Pré-requisitos:

- mise.
- Node.js 24.24.0 e Yarn 4.19.0 (instalados pelo mise).
- Wrangler (instalado pelas dependências fixadas).
- Uma conta Cloudflare com D1 e Email Service, quando aplicável.
- Credenciais AWS SES com permissões mínimas, somente para testes em ambiente controlado.

Comandos:

```sh
mise trust
mise install
mise run install
mise run db-migrate-local
mise run check
mise run dev
```

- `mise run install` executa `yarn install --immutable` com o lockfile.
- Copie `wrangler.jsonc.example` para `wrangler.jsonc` antes de executar o Wrangler. O arquivo real é ignorado pelo Git e contém os IDs de recursos de cada ambiente.
- `mise run db-migrate-local` aplica a migração no D1 local.
- `mise run check` executa typecheck, lint, verificação de formatação e testes.
- `mise run dev` inicia o Worker local.
- Para variáveis locais, crie `.dev.vars` a partir de [`.env.example`](.env.example). `.dev.vars` é ignorado pelo Git.
- Para HTTP local no staging, crie `.dev.vars.staging`, execute `mise run db-migrate-staging-local` e `mise run dev-staging`, e envie a requisição sem JWT do Access. O staging na nuvem continua exigindo Access; veja [`docs/deployment.md`](docs/deployment.md#local-http-against-staging).

Os testes executam offline, com D1 local, provedores falsos e resolvedor MX falso. Nenhum teste padrão chama AWS, Cloudflare ou DNS externo. O job `verify` do GitLab CI executa `yarn install --immutable` e `yarn run check`; o job `bundle` acrescenta um `wrangler deploy --dry-run` sem credenciais para os dois perfis.

## Configuração

As variáveis de ambiente estão documentadas em [`.env.example`](.env.example) e os metadados completos em [`docs/configuration.md`](docs/configuration.md). Os valores de cada ambiente devem ser configurados no Cloudflare, e os segredos com `wrangler secret put --env <staging|production>`.

| Variável                       | Finalidade                                           |
| ------------------------------ | ---------------------------------------------------- |
| `EMAIL_PROVIDER_ORDER`         | Ordem da cadeia de provedores.                       |
| `AWS_SES_ENABLED`              | Habilita AWS SES.                                    |
| `CLOUDFLARE_EMAIL_ENABLED`     | Habilita Cloudflare Email Service.                   |
| `AWS_QUOTA_WEIGHT`             | Peso da cota da AWS.                                 |
| `CLOUDFLARE_QUOTA_WEIGHT`      | Peso da cota da Cloudflare.                          |
| `MONTHLY_EMAIL_LIMIT`          | Limite global mensal de envios bem-sucedidos.        |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | Limiar de alerta de cota.                            |
| `MAX_MESSAGE_BYTES`            | Limite de mensagem decodificada.                     |
| `RETENTION_MONTHS`             | Retenção dos metadados no D1.                        |
| `AWS_SES_REGION`               | Região AWS SES configurável por ambiente.            |
| `ALLOWED_RECIPIENTS`           | Allowlist opcional; vazio desabilita a lista.        |
| `HTTP_API_ENABLED`             | Habilita HTTP; exige Access quando habilitado.       |
| `ENVIRONMENT`                  | `local`, `staging` ou `production`.                  |
| `LOCAL_HTTP_AUTH_BYPASS`       | Bypass HTTP local; rejeitado fora de `local`.        |
| `CLOUDFLARE_ACCOUNT_ID`        | Conta usada na consulta de supressões da Cloudflare. |

Segredos/configuração sensível: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `AWS_SESSION_TOKEN` (opcional), `ADDRESS_HASH_KEY`, `ALLOWED_SENDERS`, `AWS_SES_CONFIGURATION_SET` (opcional), `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCESS_AUDIENCE` e `CLOUDFLARE_ACCESS_ISSUER`.

## Deploy

1. Crie os bancos D1 e as identidades de envio separados; consulte a [receita de deploy](docs/deployment.md).
2. Copie `wrangler.jsonc.example` para `wrangler.jsonc` (o arquivo é ignorado pelo Git) e substitua os IDs de D1 e os valores de cada ambiente.
3. Configure os segredos de cada ambiente com `wrangler secret put --env <staging|production>`.
4. Aplique as migrações: `mise run db-migrate-staging` e `mise run db-migrate-production` (inclui a tabela de templates armazenados).
5. Valide o build: `mise run dry-run-staging` e `mise run dry-run-production`.
6. Publique primeiro em staging: `mise run deploy-staging` ou execute o job manual `deploy:staging` no GitLab.
7. Verifique o envio controlado e só então publique produção: `mise run deploy-production` ou execute o job manual `deploy:production`.
8. Verifique Access, D1, cota, provedores e `UNKNOWN`.

Os jobs de deploy do GitLab são manuais e restritos por branch: `deploy:staging` executa a partir de `staging`, e `deploy:production` a partir de `main`. Eles são serializados por ambiente, leem a configuração real do Wrangler de variáveis protegidas do tipo File e nunca executam migrações; consulte [`docs/operations.md`](docs/operations.md#gitlab-release-pipeline) para o fluxo de branches, variáveis, proteção de ambientes e verificações prévias.

## Versionamento

O projeto usa GitLab como fonte de verdade e GitHub como espelho, com `origin` configurado para push nos dois destinos. A implementação atual deve ser revisada e integrada conforme o fluxo GitLab Flow; não há deploy automático, e o deploy de produção exige um job manual e aprovação do ambiente.

## Documentação

- [Plano do projeto](docs/project-plan.md)
- [Receita de deploy e setup](docs/deployment.md)
- [Guia manual de recursos cloud](docs/manual-cloud-setup.md)
- [Metadados de configuração](docs/configuration.md)
- [Diagramas](docs/diagrams/README.md)
- [Arquitetura](docs/architecture.md)
- [Contrato da API](docs/api-contract.md)
- [Contrato RPC](docs/rpc-contract.md)
- [Plano de esquema D1](docs/schema-plan.md)
- [Dados e privacidade](docs/data-and-privacy.md)
- [Operações](docs/operations.md)
- [ADR 0001: cadeia de provedores](docs/adr/0001-provider-chain.md)
- [Contrato HTTP OpenAPI](openapi.yaml)

## Limitações atuais

- O Worker de produção está publicado, mas o envio em produção ainda não foi validado por envio controlado nem liberado após revisões de segurança e privacidade.
- Não há ingestão de bounce pós-envio; a validação é somente pré-envio.
- Não há verificação de malware em anexos.
- Mensagens entre 10 MB e 20 MB podem não ser aceitas pelo AWS SES.
- O SES sandbox limita destinatários e volume; produção exige verificação de identidade e acesso de produção.
- O Cloudflare Email Service exige domínio de envio configurado e pode limitar destinatários conforme o plano.
- `UNKNOWN` exige reconciliação manual e nunca é reenviado automaticamente.
- O HTTP da produção permanece desabilitado por padrão; o staging é somente RPC até que o HTTP seja habilitado explicitamente atrás do Access.
- Templates armazenados não têm API nem interface de gestão; administradores editam a tabela D1 diretamente.
- Backup, retenção do provedor e revisão de privacidade ainda precisam ser concluídos.
