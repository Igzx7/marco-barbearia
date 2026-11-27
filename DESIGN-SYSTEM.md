# Obsidian Gold

A identidade usa Obsidian como base, Midnight para navegação e áreas secundárias, Graphite nas superfícies e Gold para ações prioritárias. Playfair Display mantém a hierarquia editorial. DM Sans é o padrão da navegação, dos controles e dos dados operacionais.

| Token | Valor | Aplicação |
| --- | --- | --- |
| Obsidian | `#090D0D` | Fundo e texto sobre dourado |
| Midnight | `#111820` | Áreas secundárias, sidebar e campos |
| Graphite | `#211F1C` | Cards, painéis e modais |
| Gold | `#F4CB52` | Ações primárias, foco, aviso e série principal |
| Champagne | `#F5E9D0` | Texto principal, títulos e suporte da logo |
| Muted | `#A39B8C` | Texto secundário |
| Emerald | `#65D991` | Sucesso e indicadores favoráveis |
| Ruby | `#E57373` | Erro, estados destrutivos e indicadores desfavoráveis |

## Tokens e componentes

`styles/obsidian-gold.css` é carregado antes dos estilos de cada página. Use os tokens semânticos, por exemplo `--background`, `--surface-card`, `--surface-modal`, `--surface-input`, `--text-secondary`, `--text-on-gold`, `--accent` e `--focus`. Os aliases antigos continuam disponíveis para os seletores que compõem com os estilos existentes. Mantenha cores de texto, bordas e fundos de estados juntos na definição do componente.

- `--accent-hover` usa `#FFDA74`, `--line-control` usa `#827351` e `--state-disabled` usa `#918B7F`. Bordas decorativas e fundos de estado são versões translúcidas da paleta.
- As séries secundárias usam `#B7B0A3`, `#91CFAC`, `#A2AAB7` e `#CE9B87`. A linha principal, o preenchimento, as legendas e os tooltips compartilham a paleta sem alterar séries, escalas ou valores.
- `--radius-button`, `--radius-compact`, `--radius-card` e `--radius-modal` definem 8, 6, 12 e 16 px. Controles circulares mantêm sua geometria. Os botões próprios do modal de Reels conservam a regra homologada de 8 px.
- Botões secundários usam superfície escura ou transparência com borda. Mensagens de sucesso e erro conservam texto de estado. Horários indisponíveis usam o estado desabilitado e texto riscado. O foco tem contorno visível.
- `--shadow-card`, `--shadow-modal`, `--gradient-card`, `--gradient-ambient` e os degradês de fotografia e cabeçalho são usados pontualmente. A logo original usa um suporte Champagne para manter suas letras escuras legíveis.
- `--transition-control` usa 180 ms. Respeite `prefers-reduced-motion` em novas transições. Gráficos, tabelas e controles preservam seus padrões de responsividade e rolagem interna.

## Validação

No Edge, foram verificadas as larguras 320, 390, 768, 1024, 1440 e 1920 px. As combinações sólidas verificadas foram Champagne sobre Obsidian (16,23:1), Muted sobre Graphite (5,97:1), Obsidian sobre Gold (12,57:1), Ruby sobre Graphite (5,50:1), Emerald sobre Graphite (9,31:1) e borda de controle sobre Midnight (3,85:1). O roteiro verificou foco visível no menu, nomes acessíveis do modal e do X na árvore de acessibilidade e restauração do foco. Esses resultados cobrem os elementos avaliados. O iframe oficial permanece sob controle do provedor.

Os recursos CSS passaram de 68.266 para 74.956 bytes crus e de 14.576 para 15.862 bytes em gzip, somados por arquivo. Os dois scripts de gráficos passaram de 8.120 para 8.106 bytes em gzip. A comparação é de tamanho de ativos locais, não de latência ou Core Web Vitals. As comparações da homologação usaram dados sintéticos.


## Integração local

O checkpoint Obsidian Gold foi integrado à main na CODEX-039C. A avaliação de acessibilidade foi amostral. Core Web Vitals não foram medidos.