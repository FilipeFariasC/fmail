# FMail

FMail é um serviço pequeno de envio de e-mail executado em Cloudflare Workers. Ele expõe uma única interface de envio por Service Binding RPC e, opcionalmente, por HTTP multipart autenticado com Cloudflare Access. O envio usa uma cadeia ordenada de provedores, com AWS SES como primeiro provedor e Cloudflare Email Service como alternativa.

> **Estado atual:** scaffold de planejamento. Este repositório ainda não contém código de aplicação, migrações, testes de comportamento, dependências fixadas ou configuração de remotes Git.

## Objetivo

- Enviar até 300 e-mails bem-sucedidos por mês, com limite global.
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

O Worker não possui rota pública por padrão. O HTTP só deve ser habilitado com autenticação Cloudflare Access, limite de requisições e parsing multipart limitado.

## Contrato de envio

Os campos abaixo são compartilhados entre RPC e HTTP. O contrato completo está em [`docs/api-contract.md`](docs/api-contract.md).

| Campo | Obrigatório | Descrição |
| --- | --- | --- |
| `idempotencyKey` | Sim | Chave opaca para evitar envio duplicado. |
| `from` | Sim | Remetente permitido e verificado. |
| `fromDisplayName` | Não | Nome exibido no e-mail. |
| `to` | Sim | Um destinatário no escopo inicial. |
| `subject` | Sim | Assunto do e-mail. |
| `content` | Sim | Corpo em texto simples ou HTML. |
| `contentType` | Sim | `text/plain` ou `text/html`. |
| `attachment` | Não | Um anexo binário limitado. |

O limite máximo de mensagem decodificada, incluindo anexo, é **20 MB**. Cada anexo também deve respeitar esse limite.

## Validações antes do envio

- Sintaxe de remetente e destinatário com biblioteca compatível com Workers.
- Normalização de domínio em minúsculas.
- Consulta MX do domínio de destino.
- Consulta de listas de supressão conhecidas dos provedores, quando disponíveis.
- Bloqueio de cabeçalhos com CR/LF, nomes de arquivo inseguros e tipos MIME não suportados.
- Limite de tamanho total e por anexo.
- Remetente restrito às identidades configuradas.

Falhas de consulta de supressão resultam em status `ERROR` e não devem prosseguir para envio. Não há processamento de bounce pós-envio nesta versão.

## Provedores, cadeia e cotas

- Ordem padrão: `aws,cloudflare`.
- Produção inicial: AWS habilitado; Cloudflare desabilitado.
- Divisão de cota padrão: AWS `2/3` e Cloudflare `1/3`, expressa como pesos `2` e `1`.
- A cota global é de 300 envios **bem-sucedidos** por mês.
- Apenas envios bem-sucedidos consomem cota.
- Falhas definitivas liberam a reserva.
- Resultados ambíguos permanecem como `UNKNOWN` e mantêm uma reserva temporária até reconciliação; não contam como sucesso.
- Um timeout nunca deve acionar o próximo provedor automaticamente.
- Reutilizar a mesma `idempotencyKey` retorna o resultado existente e nunca reenvia.
- Reutilizar a chave com conteúdo diferente é rejeitado.

## Dados e retenção

O D1 armazena apenas metadados operacionais:

- identificadores opacos de envio e tentativa;
- HMAC do endereço de remetente e destinatário;
- domínio normalizado em texto claro;
- HMAC da identidade do usuário HTTP;
- provedor, status, código de erro limitado e timestamps;
- período e estado da reserva de cota.

Não são armazenados corpo, assunto, anexos, endereços em texto claro, credenciais ou respostas brutas dos provedores. Os registros são removidos após **seis meses** por rotina de retenção.

## Segurança

- Credenciais AWS e a chave HMAC são secrets do Worker, nunca variáveis públicas, código, D1 ou logs.
- O HTTP exige Cloudflare Access e validação do JWT.
- O RPC depende de Service Binding e de uma allowlist explícita de chamadores.
- Logs devem conter somente ID opaco, origem, provedor, status, duração e código de erro limitado.
- Dados de teste devem ser sintéticos.

Aspectos de base legal, transferência internacional, retenção de provedores, backups e direitos dos titulares ainda precisam de revisão de privacidade antes de produção.

## Estrutura do repositório

```text
.
├── .env.example
├── README.md
├── README.en.md
├── package.json
├── tsconfig.json
├── vitest.config.ts
├── eslint.config.mjs
├── .prettierrc.json
├── wrangler.jsonc
├── docs/
│   ├── project-plan.md
│   ├── architecture.md
│   ├── api-contract.md
│   ├── schema-plan.md
│   ├── data-and-privacy.md
│   ├── operations.md
│   └── adr/0001-provider-chain.md
└── openapi.yaml
```

## Desenvolvimento local

Pré-requisitos previstos:

- Node.js 22 ou superior.
- Wrangler.
- Uma conta Cloudflare com D1 e Email Service, quando aplicável.
- Credenciais AWS SES com permissões mínimas, somente para testes em ambiente controlado.

As dependências ainda não foram fixadas. Após a fatia de implementação, os comandos previstos são:

```sh
npm install
npm run typecheck
npm test
npm run lint
npm run format
npm run dev
```

Os testes devem executar offline, com D1 local, provedores falsos e resolvedor MX falso. Nenhum teste padrão deve chamar AWS, Cloudflare ou DNS externo.

## Configuração

As variáveis de ambiente estão documentadas em [`.env.example`](.env.example). Os valores de produção devem ser configurados no ambiente Cloudflare, e os segredos com `wrangler secret put`.

| Variável | Finalidade |
| --- | --- |
| `EMAIL_PROVIDER_ORDER` | Ordem da cadeia de provedores. |
| `AWS_SES_ENABLED` | Habilita AWS SES. |
| `CLOUDFLARE_EMAIL_ENABLED` | Habilita Cloudflare Email Service. |
| `AWS_QUOTA_WEIGHT` | Peso da cota da AWS. |
| `CLOUDFLARE_QUOTA_WEIGHT` | Peso da cota da Cloudflare. |
| `MONTHLY_EMAIL_LIMIT` | Limite global mensal de envios bem-sucedidos. |
| `MONTHLY_EMAIL_WARN_THRESHOLD` | Limiar de alerta de cota. |
| `MAX_MESSAGE_BYTES` | Limite de mensagem decodificada. |
| `RETENTION_MONTHS` | Retenção dos metadados no D1. |
| `AWS_SES_REGION` | Região AWS SES configurável por ambiente. |
| `ALLOWED_SENDERS` | Remetentes permitidos. |
| `HTTP_API_ENABLED` | Habilita a interface HTTP opcional. |

Segredos previstos: `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, `ADDRESS_HASH_KEY`, `CLOUDFLARE_ACCESS_AUDIENCE` e `CLOUDFLARE_ACCESS_ISSUER`.

## Versionamento

O projeto adotará GitLab como fonte de verdade e GitHub como espelho. A inicialização local e a configuração de remotes dependem da confirmação das URLs dos repositórios e de aprovação separada pela skill Git. Nenhum commit, push ou criação de repositório remoto foi executado.

## Documentação

- [Plano do projeto](docs/project-plan.md)
- [Arquitetura](docs/architecture.md)
- [Contrato da API](docs/api-contract.md)
- [Plano de esquema D1](docs/schema-plan.md)
- [Dados e privacidade](docs/data-and-privacy.md)
- [Operações](docs/operations.md)
- [ADR 0001: cadeia de provedores](docs/adr/0001-provider-chain.md)
- [Contrato HTTP OpenAPI](openapi.yaml)

## Limitações atuais

- Não há código de aplicação.
- Não há migrações D1.
- Não há testes de comportamento.
- Não há CI/CD ou infraestrutura como código.
- Não há remotes Git configurados.
- Nenhum recurso Cloudflare ou AWS foi criado ou alterado.
