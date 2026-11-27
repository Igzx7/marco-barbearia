# Reels e destaques

A seção pública fica imediatamente após o banner principal, antes dos serviços e aparece apenas quando está ativa e possui pelo menos um Reel autorizado, publicado e com capa disponível. O painel administrativo usa a sessão existente e restringe as rotas aos administradores. O registro guarda data de criação, última alteração e responsável.

## Dados e API

A migração independente em `server/reels-migration.js` é aditiva, idempotente e executada em uma transação SQLite. `social_reels` guarda URL canônica única, metadados, ordem, estado, autorização e identificação de demonstração. `social_reels_settings` guarda as configurações da seção. A API está descrita em [API.md](API.md).

O cadastro aceita URLs HTTPS do Instagram no formato `/reel/CÓDIGO/` ou `/p/CÓDIGO/`. O caminho original é preservado, os parâmetros e fragmentos são removidos e o identificador impede duplicidade entre formatos. Um permalink `/p/` pode apontar para uma publicação sem vídeo. O administrador confirma que o conteúdo é audiovisual. Novos registros usam o nome da personalidade para gerar o título interno e sugerir texto alternativo. Títulos históricos são preservados quando o campo não é enviado. A publicação exige autorização expressa. A reordenação recebe a lista completa por ordem de exibição e é atômica. O arquivamento preserva os dados e pode ser revertido no editor.

## Capas e autorização

No modal de cadastro, selecione ou arraste um JPEG, PNG ou WebP estático de até 5 MB. Confira a prévia, ajuste a posição horizontal e vertical em **Opções adicionais** e clique em **Confirmar imagem**. A confirmação inclui a capa na biblioteca. Salvar o Reel associa a capa ao registro. O enquadramento é salvo por Reel e aplicado em um card 9:16 com preenchimento proporcional. A biblioteca permite reutilizar capas e excluir itens sem referências, mediante confirmação. Capas associadas a registros publicados, ocultos ou arquivados permanecem protegidas. Capas provisionadas anteriormente continuam disponíveis.

O servidor limita uploads a duas operações simultâneas. Ele verifica extensão, MIME, assinatura, estrutura e decodificação, rejeita animações e limita cada lado a 6000 pixels e o total a 12 milhões de pixels. O `sharp` aplica a orientação visual, redimensiona para até 1600 px por lado e regrava em WebP de qualidade 88, com descarte dos metadados de origem, incluindo EXIF e GPS. O arquivo original é descartado. Identificadores UUID são gerados pelo servidor.

A migração aditiva cria `social_reels_media`, adiciona `crop_x` e `crop_y` com centro padrão e indexa a associação existente por capa. Os bytes reprocessados e metadados ficam no SQLite da instância. Essa escolha mantém associação, exclusão e backup atômicos, sem cópias soltas em um diretório de uploads. Para backup e restauração conjunta, use o backup consistente do SQLite para copiar o banco inteiro, incluindo `social_reels_media`, e valide integridade e referências na cópia. Se houver capas legadas provisionadas fora do Git, inclua também `assets/images/reels/` no backup. Capas novas só são acessíveis a administradores ou quando associadas a uma publicação autorizada em uma seção ativa.

Confirme os direitos de uso do vídeo, da capa e da imagem das pessoas antes de marcar a autorização. Use nomes de personalidades apenas quando autorizado. A contagem aproximada de seguidores é texto manual e começa com “Cerca de 25 mil seguidores”. A interface não apresenta selo de verificação.

## Incorporação e privacidade

O aviso junto aos cards informa que abrir uma capa autoriza o player para aquele vídeo quando o bloqueio está desativado. O bloqueio é persistido no navegador e impede a criação do iframe. A prévia administrativa mantém confirmação explícita. O indicador tem timeout de 12 segundos e o link direto permanece disponível. O player aponta para o permalink canônico, no formato `/reel/` ou `/p/`, com sufixo `embed/`, sem autoplay, sem script da Meta na página hospedeira e sem token. A política das duas páginas restringe frames a `https://www.instagram.com`. O link oficial permanece disponível porque a página hospedeira não consegue confirmar se um iframe de outro domínio realmente reproduziu o vídeo. Fechar o modal remove o iframe e devolve o foco ao controle de origem.

A incorporação depende de o conteúdo ser público e permitir incorporação, da disponibilidade do Instagram e dos bloqueios do navegador. Referência da plataforma: [Meta Instagram oEmbed](https://developers.facebook.com/docs/graph-api/reference/instagram-oembed). Antes de publicar, valide os quatro permalinks autorizados e integre o botão de permissão ao mecanismo de consentimento da operação se aplicável.

## Homologação local

Na raiz do projeto, aponte `DATABASE_PATH` para `data/reels-demo.sqlite`, configure `REELS_DEMO=true`, `PORT=3009`, `HOST=127.0.0.1` e credenciais demonstrativas de administrador e profissionais. Use `WHATSAPP_MODE=simulated`, `WHATSAPP_REAL_SEND_ENABLED=false` e `REMINDERS_ENABLED=false`. Execute `node scripts/seed-reels-demo.js` e depois `node server.js`. Em produção, use as configurações do ambiente e deixe `REELS_DEMO` desativado. Os quatro exemplos são sintéticos e usam prévia local sem chamadas ao Instagram.


## Substituição de um registro demonstrativo

No painel de demonstração, abra **Editar** e preencha **URL do Instagram**. Informe o nome da personalidade, selecione uma capa autorizada que não seja de demonstração e confirme novamente os direitos de uso. O registro mantém o ID e o status selecionado, recebe o permalink canônico e deixa de ser demonstrativo após o salvamento. A URL vazia no formulário mantém a demonstração. A confirmação é necessária também para salvar a conversão como oculta.


## Ativação na instância principal

O CODEX-038D integra sharp 0.35.5 pelo arquivo de lock e migra a biblioteca no SQLite da instância. A biblioteca e a seção pública começam vazias quando não havia conteúdo cadastrado. Para cadastrar conteúdo oficial, use **Reels e destaques**, selecione a capa, confirme imagem e direitos de uso e salve com o status desejado. A incorporação continua condicionada à permissão do visitante e à disponibilidade do conteúdo no Instagram.