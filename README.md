# Rumo à Aprovação

Aplicativo independente e instalável (PWA) para controlar estudos para
concursos, no mesmo padrão do AutoCare, do BlueAngel e do Bolso em Dia.

Estrutura igual à da planilha de estudos:
**Bloco → Disciplina / Projeto → Módulo / Tópico → Assunto Detalhado do
Edital**. Você cadastra o concurso e alimenta o plano manualmente:
bloco e disciplina são **criados por você** (nem todos os concursos são
iguais; há apenas sugestões opcionais, nenhuma lista fixa obrigatória).
Ao cadastrar um assunto em **Novo assunto**, dá para escolher um bloco e
uma disciplina existentes ou escrever novos e criá-los na hora, sem sair
do formulário, seguindo a ordem e os rótulos da planilha. O plano e os
relatórios são agrupados por Bloco → Disciplina / Projeto, mostrando
Módulo / Tópico e Assunto Detalhado do Edital. Cada
assunto/tópico já nasce com as métricas de planejamento da planilha:

- Status: **Pendente**, **Em andamento**, **Finalizado** ou **Em revisão**
  (troca com um toque no próprio tópico);
- Teoria lida (sim/não);
- Quantidade de questões feitas e questões acertadas, com o
  **% de acertos calculado automaticamente**;
- Data de início e data de fim;
- **Revisões espaçadas de 24h, 7 dias e 30 dias**, agendadas
  automaticamente ao finalizar o tópico, com tela de revisões e
  notificações;
- Anotações / fonte de referência.

O painel (Início e Relatórios) resume as métricas no geral, por bloco e
por disciplina: total de tópicos, concluídos, em andamento, pendentes,
progresso %, teoria lida, questões feitas e % de acertos médio — como a
aba Painel e Progresso da planilha. Também mostra os próximos tópicos e
onde você mais erra.

## Começa vazio, com exemplo opcional

A primeira abertura é **vazia**, pronta para cadastrar o próximo concurso.
O botão **Carregar plano de exemplo (IFAP)** carrega parte de uma planilha
de estudos (5 disciplinas, 19 tópicos) como modelo de estrutura e
métricas. Esse concurso de exemplo já passou e está claramente marcado
como encerrado; ele entra como um concurso comum e pode ser excluído a
qualquer momento.

Também é possível **importar um plano em JSON** (concurso, disciplinas e
tópicos) em Mais → Importar plano JSON, para alimentar um edital novo de
uma vez ou receber pacotes futuros. Formato:

```json
{
  "tipo": "plano-concurso",
  "versao": 1,
  "concurso": { "nome": "...", "orgao": "...", "cargo": "...", "edital": "..." },
  "disciplinas": [
    { "nome": "Língua Portuguesa", "bloco": "Conhecimentos Gerais",
      "topicos": [
        { "nome": "Leitura e Texto", "assunto": "...", "status": "pendente",
          "teoriaLida": false, "questoesFeitas": 0, "questoesAcertos": 0 }
      ] }
  ]
}
```

Questões elaboradas não fazem parte desta versão; a estrutura de dados já
reserva espaço para pacotes de questões futuros.

## Onde os dados ficam

- **Padrão: só neste telefone.** Sem conta, sem token e sem internet;
  o topo mostra "Só neste telefone".
- **Nuvem opcional (desligada):** em Mais → Nuvem (opcional), salvar
  também num repositório **privado** do GitHub, com token fino limitado
  somente àquele repositório, configurado no aparelho. Conflito de
  sincronização nunca sobrescreve silenciosamente: o aplicativo pede
  para escolher a versão.
- **Backup:** exportar/importar JSON sem token, em Mais → Backup.
- Tema Automático/Claro/Escuro e notificações de revisão pendente neste
  aparelho (sem servidor push: os avisos são verificados ao abrir ou
  voltar ao aplicativo; não é um alarme garantido com o app fechado por
  muito tempo).
- Funciona offline depois da primeira abertura e instala como aplicativo
  de verdade (ícone na tela inicial, tela de abertura, sem barra do
  navegador).

## Publicação (passo a passo)

1. Crie um repositório **público** chamado **`rumo-a-aprovacao-app`**
   (somente o aplicativo, sem dados pessoais).
2. Crie um repositório **privado** chamado **`rumo-a-aprovacao-dados`**
   (somente o arquivo `dados.json` com os registros).
3. Selecione os dois repositórios no acesso da Muse, como nos outros
   aplicativos.
4. Envie para a raiz do `rumo-a-aprovacao-app` todos os arquivos deste
   pacote (`index.html`, `app.css`, `app.js`, `prefs.js`,
   `manifest.webmanifest`, `sw.js`, `icon.svg`, os PNGs de ícone e este
   `README.md`).
5. No repositório `rumo-a-aprovacao-app`:
   **Settings → Pages → Source: Deploy from a branch → Branch: main →
   /(root) → Save**.
6. O aplicativo fica em
   `https://SEU-USUARIO.github.io/rumo-a-aprovacao-app/`.
   Abra no Chrome do celular e toque em **Instalar aplicativo**; depois
   abra pelo ícone.
7. Para a nuvem (opcional), gere um token fino em
   `https://github.com/settings/personal-access-tokens/new`:
   nome sugerido `Rumo à Aprovação - celular`, validade de 1 ano,
   **Only select repositories → somente `rumo-a-aprovacao-dados`**,
   **Contents: Read and write**. Cole o token só dentro do aplicativo
   instalado (Mais → Nuvem (opcional)); nunca envie o token por mensagem.
   O aplicativo cria o `dados.json` sozinho ao ativar a nuvem.

## Limitações

- Cada salvamento na nuvem regrava o `dados.json` inteiro; em conflito,
  a escolha da versão é manual (sem mesclagem registro a registro).
- Notificações sem servidor push: verificação ao abrir/voltar/estar
  ativo.
- Sem questões elaboradas nesta versão; o controle é do plano, do
  progresso e das métricas que você registra.
