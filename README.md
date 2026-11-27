# Marco Barbearia — Obsidian Gold

Versão para o curso, com site público, agendamento e cancelamento, painel administrativo e profissional, Reels e gestão financeira simulada.

## Requisitos

- Git, Node.js **22.9.0 ou superior** e npm. A validação utilizou Node.js 24.13.0.
- No Windows, use `npm.cmd` no PowerShell se a execução de scripts estiver desabilitada.

## Instalação

```sh
git clone https://github.com/Igzx7/marco-barbearia.git
cd marco-barbearia
npm ci
```

Copie `.env.example` para `.env` com `cp .env.example .env` no macOS/Linux ou `Copy-Item .env.example .env` no PowerShell. Edite as entradas abaixo para uma demonstração local. Substitua as linhas já existentes e mantenha os campos de credenciais de integrações vazios.

```dotenv
PORT=3000
HOST=127.0.0.1
ADMIN_PASSWORD=curso-admin-demo-2026
BARBER_PASSWORDS={"Marco":"curso-marco-demo-2026","Rafael":"curso-rafael-demo-2026","Lucas":"curso-lucas-demo-2026","Bruno":"curso-bruno-demo-2026"}
WHATSAPP_MODE=simulated
WHATSAPP_REAL_SEND_ENABLED=false
REMINDERS_ENABLED=false
```

As senhas acima são públicas e servem somente para o curso, em localhost. A central de pagamentos utiliza exclusivamente o provedor simulado. O webhook desse provedor é administrativo e tem uma assinatura de fallback de demonstração.

## Banco, servidor e testes

```sh
npm start
```

Na primeira inicialização, a aplicação cria `data/barbearia.sqlite` e aplica as migrações automaticamente. Para outra porta, altere `PORT` no `.env`. Para usar outro banco local, defina `DATABASE_PATH` antes de iniciar. O banco fica fora do Git.

Abra `http://127.0.0.1:3000` para o site público e `http://127.0.0.1:3000/admin.html` para o painel. Escolha **Administrador** ou um dos profissionais do exemplo e use a senha demonstrativa correspondente. O banco vazio permite abrir o dashboard e cadastrar dados durante a aula.

```sh
npm test
```

Os testes usam bancos e servidores isolados. Para exercitar relatórios com dados sintéticos, consulte o script `scripts/seed-financial-demo.js`. Ele exige um banco separado dentro de `demo-data/`. A seção pública de Reels aparece quando há conteúdo publicado e autorizado.

## Documentação

- [API](API.md)
- [Financeiro](CONTRACT-FINANCIAL.md) e [pagamentos](CONTRACT-PAYMENTS.md)
- [Lembretes](CONTRACT-REMINDERS.md) e [Reels](CONTRACT-REELS.md)
- [Design system Obsidian Gold](DESIGN-SYSTEM.md)
