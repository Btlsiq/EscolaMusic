# Atualizar Cassimiro Music & Co.

Os alunos e professores entram com um código e uma senha. O administrador cadastra os perfis e define as senhas pelo portal. Cada usuário também pode trocar a própria senha. Se esquecer, pede uma nova à escola. O acesso `RODRIGO` é separado e permite consultar os painéis e abrir prévias dos portais.

## 1. Antes de atualizar

- Guarde uma cópia dos arquivos antigos do GitHub. Se o Supabase atual já contiver dados reais, faça uma cópia protegida do banco e confirme os dados com uma fonte confiável. O registro antigo podia ser alterado sem autenticação e continha senhas. Guarde a cópia fora do GitHub.
- Se houver dados reais, execute `00_bloquear_versao_antiga.sql` no **SQL Editor do projeto antigo**. Isso preserva a tabela e impede novas leituras e gravações pela versão antiga. A página antiga perde o acesso à nuvem a partir desse momento.
- Para experimentar primeiro, use um projeto Supabase de teste e registros fictícios. Na primeira instalação no projeto de uso real, siga os passos abaixo. Se já tiver instalado a V2 de e-mail, aplique `01` novamente, crie os acessos reservados e atribua códigos aos perfis na interface. Evite reaplicar `03` em um banco que já tem registros V2.

## 2. Montar a estrutura no Supabase

1. Entre no projeto escolhido e abra **SQL Editor → New query**. Cole todo o conteúdo de `01_estrutura.sql` e clique **Run**.
2. Em **Authentication**, desative **Allow new users to sign up**. Mantenha o provedor **Email** ativo. Em **Authentication → Users**, use a opção para criar um usuário manualmente e marque a confirmação automática. Crie a conta com o identificador `admin@acesso.cassimiro.invalid` e defina a senha da escola.
3. Para seu acesso particular, crie também a conta confirmada `rodrigo@acesso.cassimiro.invalid`, com uma senha exclusiva. Esses endereços são identificadores internos para o Supabase Auth. Alunos, professores e administradores usam só o código na tela de login.
4. Abra `02_vincular_administrador.sql`. Execute o primeiro bloco para vincular o `ADMIN`. Para vincular `RODRIGO`, execute também o segundo bloco, sem as linhas de comentário `/*` e `*/`.
5. **Se tiver dados reais na tabela antiga e quiser migrá-los**, mantenha a tabela antiga bloqueada e rode `03_migrar_registros.sql` no mesmo projeto, antes de cadastrar qualquer registro na nova versão. O script preserva os códigos válidos de alunos e professores. Defina senhas novas pela tela de **Alunos e Logins** ou **Professores**. As senhas antigas devem ser tratadas como expostas. Se houver apenas exemplos, pule este passo.

## 3. Publicar a função que permite ao administrador definir senhas

1. No Supabase, abra **Edge Functions → Deploy a new function → Via Editor**. Nomeie a função `gerenciar-acesso`.
2. Substitua o código do editor por todo o conteúdo de `supabase/functions/gerenciar-acesso/index.ts` e publique.
3. Nas configurações dessa função, desative **Verify JWT with legacy secret** ou **Enforce JWT Verification**, conforme o rótulo do painel. Essa configuração é para esta função. Ela valida a sessão no próprio Supabase Auth e, antes de criar ou redefinir uma senha, consulta o banco para confirmar que a pessoa é administradora. A pasta `supabase` inclui a mesma configuração para publicação pela CLI.
4. A função usa as variáveis internas do projeto. O GitHub recebe a chave pública `sb_publishable_` e a URL. Mantenha chaves de servidor e senhas fora do GitHub.

## 4. Atualizar o GitHub Pages

1. No Supabase, abra **Settings → API Keys**. Copie a URL do projeto e a chave **Publishable** para `web/config.js`. O arquivo vem com esses dois valores vazios.
2. No repositório GitHub, abra **Settings → Pages** e confira a branch e a pasta de publicação. Em **Code**, entre nessa branch e pasta e use **Add file → Upload files**. Envie os quatro arquivos de dentro de `web`: `index.html`, `app.js`, `config.js` e `logo.jpg`. Substitua o `index.html` antigo. Publique os arquivos juntos na mesma pasta.
3. Confirme em **Commit changes** e aguarde o deploy em **Actions**. Abra a mesma URL publicada e atualize a página. Se estiver usando um atalho de tela inicial, abra primeiro o endereço no navegador para testar a publicação.
4. Entre com **ADMIN** e a senha escolhida. Cadastre um aluno de teste. Depois de salvar o cadastro, a tela abre a criação de senha. Para redefinir depois, use o ícone de chave na linha do aluno. Repita com um professor. Teste o login de cada perfil em janela separada.
5. Entre com **RODRIGO** e sua senha. Confira as telas e a prévia de um aluno ou professor. O suporte só consulta. Também pode trocar a própria senha.
6. Se importou histórico, confira os saldos, recebimentos, despesas e frequência com a versão antiga ou outro registro de confiança antes de liberar a operação. A planilha de exportação é de consulta. Guarde backups periódicos do banco para recuperação.

O GitHub Pages é adequado para o piloto com registros fictícios. O GitHub desaconselha páginas que recebem senhas e restringe o uso comercial da hospedagem Pages. Para uso real, você pode continuar com o repositório no GitHub e publicar os mesmos quatro arquivos em outra hospedagem estática. Esta versão não depende de SMTP para o fluxo de acesso. A administração da escola entrega a senha inicial individualmente.

## Se algo travar

- **O ADMIN entra, mas a senha do aluno não salva:** confirme o nome `gerenciar-acesso`, a publicação da função, o passo 3 de configuração da função e a execução de `01_estrutura.sql` no mesmo projeto.
- **A conta entra no Auth e o portal não abre:** confira o vínculo do ADMIN ou RODRIGO pelo SQL. Para alunos, confira a senha criada pela tela da escola e o status **Ativo** do cadastro.
- **A publicação ainda exibe o formulário antigo:** confira qual pasta o Pages publica e o último deploy em **Actions**.
- **Em caso de erro na migração:** preserve o banco antigo e anote a mensagem exata do SQL Editor. Os scripts de migração são transacionais e interrompem a operação se encontrarem inconsistência.

A versão foi verificada localmente com API simulada. A implantação precisa passar pelos testes dos passos 3 e 4 no seu Supabase.


## Cópias dos dados pelo portal

Atualizações que incluam o backup exigem aplicar também `supabase/04_backup_restauracao.sql`. O ADMIN recebe, por aparelho, um lembrete diário para baixar o JSON e um lembrete semanal para guardar o Excel. O arquivo JSON guarda os registros do aplicativo e configurações. Mantenha o arquivo em um local privado. A tela de restauração exige um projeto vazio com a estrutura e o ADMIN já configurados. As contas do Supabase Auth são administradas separadamente e as senhas dos alunos e professores podem ser redefinidas no portal restaurado. Em caso de recuperação integral das contas, use o backup do banco com o procedimento oficial do Supabase Auth.
