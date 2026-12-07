    function escapeHtml(value) {
      return String(value ?? '').replace(/[&<>"']/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      })[character]);
    }

    function encodeAction(value) {
      return encodeURIComponent(String(value ?? '')).replace(/'/g, '%27');
    }

    // =========================================================================
    // CONFIGURAÇÃO SUPABASE (NUVEM) & LOGO DA ESCOLA
    // =========================================================================
    const { url: SUPABASE_URL, key: SUPABASE_PUBLISHABLE_KEY } = window.CASSIMIRO_CONFIG ?? {};
    const SCHOOL_LOGO = new URL("./logo.jpg", location.href).href;

    const schoolDateFormatter = new Intl.DateTimeFormat('en-CA', { timeZone:'America/Sao_Paulo', year:'numeric', month:'2-digit', day:'2-digit' });
    function getTodayStr() {
      const fields = Object.fromEntries(schoolDateFormatter.formatToParts().map(({type,value}) => [type,value]));
      return [fields.year,fields.month,fields.day].join('-');
    }

    const WEEKDAYS = [
      { id: 1, short: 'Seg', full: 'Segunda-feira' },
      { id: 2, short: 'Ter', full: 'Terça-feira' },
      { id: 3, short: 'Qua', full: 'Quarta-feira' },
      { id: 4, short: 'Qui', full: 'Quinta-feira' },
      { id: 5, short: 'Sex', full: 'Sexta-feira' },
      { id: 6, short: 'Sáb', full: 'Sábado' }
    ];

    const db = SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_') && window.supabase?.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
    });
    const collections = ['accounts','students','users','payments','expenses','attendance','notices'];
    let baseline = new Map();
    let signedUser = null;
    let busy = false;
    let sessionEpoch = 0;
    let state = emptyState();
    let currentUser = null;
    let previewOwner = null;
    let activeTab = 'dashboard';
    let financeSubTab = 'receitas';
    let studentSearch = '';
    let studentStatusFilter = 'Todos';
    let financeMonthFilter = getTodayStr().slice(0,7);
    let financeStatusFilter = 'Todos';
    let scheduleDayFilter = 'Todos';
    let mobileMenuOpen = false;
    let chartInstances = {};

    function emptyState() {
      const data = Object.fromEntries(collections.map(kind => [kind, []]));
      data.settings = {
        schoolName: 'Cassimiro Music & Co.', schoolSubtitle: 'Loja, Oficina & Escola de Música • Siqueira Campos - PR',
        pixKey: '', instruments: ['Violão','Guitarra','Piano / Teclado','Bateria','Canto','Violino','Baixo'],
        teachers: ['Prof. Cassimiro'], rooms: ['Sala 01']
      };
      return withCalendar(data);
    }

    function withCalendar(data) {
      Object.defineProperty(data.settings, 'currentMonth', { get: () => getTodayStr().slice(0,7) });
      return data;
    }

    function setBusy(value) {
      busy = value;
      document.getElementById('app').inert = value;
      document.getElementById('modal-backdrop').inert = value;
      const status = document.getElementById('operation-status');
      status.hidden = !value;
    }

    function readSnapshot({user, records}) {
      const next = emptyState();
      baseline = new Map();
      for (const row of records) {
        baseline.set(JSON.stringify([row.kind,row.id]), structuredClone(row.body));
        if (row.kind === 'settings') {
          const {currentMonth, allowPublicSignup, ...saved} = row.body;
          Object.assign(next.settings,saved);
        }
        else next[row.kind].push(row.body);
      }
      state = next;
      const wasPreview = signedUser && currentUser && currentUser.id !== signedUser.id;
      signedUser = user;
      if (!wasPreview) currentUser = user;
    }

    async function loadSession() {
      const epoch = sessionEpoch;
      const {data,error} = await db.rpc('cassimiro_read');
      if (error) throw error;
      if (epoch === sessionEpoch) readSnapshot(data);
    }

    async function saveState() {
      if (busy || !['admin','teacher'].includes(signedUser?.role) || currentUser?.id !== signedUser.id) return;
      const rows = new Map();
      const settings = {...state.settings};
      const settingsKey = JSON.stringify(['settings','main']);
      if (signedUser.role !== 'teacher') {
        rows.set(settingsKey,settings);
      } else if (baseline.has(settingsKey)) rows.set(settingsKey,baseline.get(settingsKey));
      for (const kind of collections) for (const row of state[kind]) {
        rows.set(JSON.stringify([kind,row.id]),row);
      }
      const changes = [];
      for (const key of new Set([...rows.keys(),...baseline.keys()])) {
        const [kind,id] = JSON.parse(key);
        const previous = baseline.get(key) ?? null;
        const next = rows.get(key) ?? null;
        if (JSON.stringify(previous) !== JSON.stringify(next)) changes.push({kind,id,previous,next});
      }
      if (!changes.length) return true;
      const epoch = sessionEpoch;
      setBusy(true);
      try {
        const {data,error} = await db.rpc('cassimiro_write',{changes});
        if (epoch !== sessionEpoch) return;
        if (error) throw error;
        readSnapshot(data);
        showToast('Alteração salva na nuvem.', 'info');
        return true;
      } catch (error) {
        if (epoch !== sessionEpoch) return;
        const previous = [...baseline].map(([key,body]) => {
          const [kind,id] = JSON.parse(key);
          return {kind,id,body:structuredClone(body)};
        });
        readSnapshot({user:signedUser,records:previous});
        try { await loadSession(); } catch {}
        showToast(error.code === '40001'
          ? 'Outro dispositivo alterou este registro. Confira os dados atualizados antes de repetir.'
          : 'Falha ao confirmar a gravação. Confira o registro antes de repetir. ' + (error.message || ''), 'error');
      } finally {
        setBusy(false);
        render();
      }
    }

    function normalizeCode(value) {
      return value.trim().toUpperCase();
    }

    function validCode(code) {
      return /^[A-Z0-9][A-Z0-9_-]{2,29}$/.test(code);
    }

    function availablePortalCode(code) {
      return validCode(code) && !['ADMIN','RODRIGO'].includes(code);
    }

    async function handleLogin(event) {
      event.preventDefault();
      if (busy || !db) return;
      const code = normalizeCode(document.getElementById('login-code').value);
      if (!validCode(code)) return showToast('Confira o código de acesso.', 'error');
      const email = code.toLowerCase() + '@acesso.cassimiro.invalid';
      const password = document.getElementById('login-password').value;
      setBusy(true);
      let authenticated = false;
      try {
        const {error} = await db.auth.signInWithPassword({email,password});
        if (error) throw error;
        authenticated = true;
        await loadSession();
        activeTab = 'dashboard';
      } catch (error) {
        if (authenticated) await db.auth.signOut({scope:'local'});
        showToast(authenticated ? 'Não foi possível abrir o portal. Confirme o vínculo com a escola e a configuração do banco.' : 'Não foi possível entrar. Confira o código e a senha.', 'error');
      } finally {
        setBusy(false);
        render();
        maybeShowBackupReminder();
      }
    }

    async function logout() {
      if (busy) return;
      setBusy(true);
      try {
        const {error} = await db.auth.signOut({scope:'local'});
        if (error) throw error;
        clearSession();
      } catch {
        showToast('Não foi possível sair. Tente novamente.', 'error');
      } finally { setBusy(false); render(); }
    }

    function clearSession() {
      sessionEpoch++;
      currentUser = signedUser = previewOwner = null;
      pendingBackupRestore = null;
      baseline.clear();
      state = emptyState();
      closeModal();
    }

    function openPortalPassword(profileId) {
      if (signedUser?.role !== 'admin' || currentUser?.id !== signedUser.id || busy) return;
      const profile = state.users.find(user => user.id === profileId);
      if (!profile || !availablePortalCode(profile.accessCode)) {
        showToast('Salve um código válido no cadastro primeiro.', 'error');
        return;
      }
      openModal(`
        <form class="p-6 space-y-4" onsubmit="savePortalPassword(event, decodeURIComponent('${encodeAction(profileId)}'))">
          <h2 class="text-xl font-bold">Definir senha do portal</h2>
          <p class="text-sm text-zinc-700">${escapeHtml(profile.name)} · Código <strong>${escapeHtml(profile.accessCode)}</strong></p>
          <label class="block text-sm">Nova senha (mínimo de 10 caracteres)<input id="portal-password" type="password" required minlength="10" autocomplete="new-password" class="block w-full border rounded-xl px-3 py-2"></label>
          <label class="block text-sm">Confirme a senha<input id="portal-confirm" type="password" required minlength="10" autocomplete="new-password" class="block w-full border rounded-xl px-3 py-2"></label>
          <div class="flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 border rounded-xl">Fechar</button>
          <button class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400">Salvar senha</button></div>
        </form>`,'max-w-md');
    }

    function openStudentPassword(studentId) {
      openPortalPassword(state.users.find(user => user.studentId === studentId)?.id);
    }

    async function savePortalPassword(event, profileId) {
      event.preventDefault();
      if (busy || signedUser?.role !== 'admin' || currentUser?.id !== signedUser.id) return;
      const password = document.getElementById('portal-password').value;
      if ([...password].length < 10 || new TextEncoder().encode(password).length > 72) {
        return showToast('Use uma senha de 10 ou mais caracteres e até 72 bytes.', 'error');
      }
      if (password !== document.getElementById('portal-confirm').value) {
        return showToast('As duas senhas precisam ser iguais.', 'error');
      }
      setBusy(true);
      try {
        const {data,error} = await db.functions.invoke('gerenciar-acesso',{body:{profileId,password}});
        if (error || !data?.ok) {
          const detail = error?.context instanceof Response ? await error.context.json().catch(() => null) : null;
          throw new Error(detail?.message || 'Confira a publicação da função no Supabase e tente novamente.');
        }
        closeModal();
        showToast('Senha definida. Informe o código e a nova senha ao usuário.', 'info');
      } catch (error) {
        showToast(error.message,'error');
      } finally {
        setBusy(false);
      }
    }

    function openPasswordModal() {
      if (!signedUser || currentUser?.id !== signedUser.id) return showToast('Volte para sua conta para trocar a senha.', 'info');
      openModal(`
        <form class="p-6 space-y-4" onsubmit="changePassword(event)">
          <h2 class="text-xl font-bold">Trocar senha</h2>
          <label class="block text-sm">Senha atual<input id="current-password" type="password" required autocomplete="current-password" class="block w-full border rounded-xl px-3 py-2"></label>
          <label class="block text-sm">Nova senha (mínimo de 10 caracteres)<input id="new-password" type="password" minlength="10" required autocomplete="new-password" class="block w-full border rounded-xl px-3 py-2"></label>
          <label class="block text-sm">Confirme a nova senha<input id="confirm-password" type="password" minlength="10" required autocomplete="new-password" class="block w-full border rounded-xl px-3 py-2"></label>
          <div class="flex justify-end gap-2"><button type="button" onclick="closeModal()" class="px-4 py-2 border rounded-xl">Cancelar</button>
          <button class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400">Salvar senha</button></div>
        </form>`,'max-w-md');
    }

    async function changePassword(event) {
      event.preventDefault();
      const password = document.getElementById('new-password').value;
      if ([...password].length < 10 || new TextEncoder().encode(password).length > 72) {
        return showToast('Use uma senha de 10 ou mais caracteres e até 72 bytes.', 'error');
      }
      const current_password = document.getElementById('current-password')?.value;
      if (password !== document.getElementById('confirm-password').value) {
        showToast('As duas senhas precisam ser iguais.', 'error');
        return;
      }
      setBusy(true);
      try {
        const {error} = await db.auth.updateUser(current_password ? {password,current_password} : {password});
        if (error) throw error;
        closeModal();
        showToast('Senha atualizada.', 'info');
      } catch (error) {
        showToast('Não foi possível atualizar a senha. ' + (error.message || ''), 'error');
      } finally { setBusy(false); render(); }
    }

    function previewUser(user) {
      if (!user || signedUser?.role === 'teacher' || signedUser?.role === 'student') return;
      previewOwner = signedUser;
      currentUser = user;
      activeTab = 'home';
      render();
    }

    function returnToAccount() {
      currentUser = signedUser;
      previewOwner = null;
      activeTab = signedUser.role === 'superadmin' ? 'support' : 'students';
      render();
    }

    function nextMonth(ym) {
      const [year,month] = ym.split('-').map(Number);
      return month === 12 ? (year + 1) + '-01' : year + '-' + String(month + 1).padStart(2,'0');
    }

    function dueInMonth(ym,day) {
      const [year,month] = ym.split('-').map(Number);
      const last = new Date(year,month,0).getDate();
      return ym + '-' + String(Math.min(last,Math.max(1,Number(day) || 10))).padStart(2,'0');
    }

    function paymentStatus(payment) {
      return payment.status === 'Pago' ? 'Pago' : payment.dueDate < getTodayStr() ? 'Atrasado' : 'Pendente';
    }



    // =========================================================================
    // PWA MANIFEST SETUP (Android & iPhone Home Screen Icon)
    // =========================================================================
    function setupPwaManifest() {
      try {
        const iconUrl = document.getElementById('apple-touch-icon-link')?.href || SCHOOL_LOGO;
        const manifest = {
          name: state.settings.schoolName || 'Cassimiro Music & Co.',
          short_name: 'Cassimiro',
          start_url: '.',
          display: 'standalone',
          background_color: '#09090b',
          theme_color: '#09090b',
          icons: [
            { src: iconUrl, sizes: '192x192', type: 'image/jpeg' },
            { src: iconUrl, sizes: '512x512', type: 'image/jpeg' }
          ]
        };
        const blob = new Blob([JSON.stringify(manifest)], { type: 'application/json' });
        const manifestUrl = URL.createObjectURL(blob);
        let link = document.getElementById('pwa-manifest');
        if (!link) {
          link = document.createElement('link');
          link.id = 'pwa-manifest';
          link.rel = 'manifest';
          document.head.appendChild(link);
        }
        link.href = manifestUrl;
      } catch (e) {}
    }

    function openInstallGuideModal() {
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <div class="flex items-center gap-3">
              <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Ícone" class="w-10 h-10 rounded-xl object-cover border border-brand-500" />
              <div>
                <h3 class="text-lg font-bold text-zinc-900">Adicionar App na Tela Inicial</h3>
                <p class="text-xs text-zinc-500">Use como aplicativo com o ícone da Cassimiro Music & Co.</p>
              </div>
            </div>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <div class="space-y-4 text-sm text-zinc-700">
            <div class="p-4 rounded-xl bg-zinc-50 border border-zinc-200">
              <p class="font-bold text-zinc-900 mb-2 flex items-center gap-2"><i data-lucide="smartphone" class="w-4 h-4 text-emerald-600"></i> No Android (Google Chrome)</p>
              <ol class="list-decimal list-inside space-y-1 text-xs text-zinc-600">
                <li>Abra o link do sistema no <strong>Google Chrome</strong>.</li>
                <li>Toque nos <strong>3 pontinhos (⋮)</strong> no canto superior direito.</li>
                <li>Toque em <strong>"Adicionar à tela inicial"</strong> ou <strong>"Instalar aplicativo"</strong>.</li>
                <li>Confirme em <strong>Adicionar</strong> — o ícone da escola aparecerá na tela.</li>
              </ol>
            </div>
            <div class="p-4 rounded-xl bg-zinc-50 border border-zinc-200">
              <p class="font-bold text-zinc-900 mb-2 flex items-center gap-2"><i data-lucide="smartphone" class="w-4 h-4 text-zinc-900"></i> No iPhone (Safari)</p>
              <ol class="list-decimal list-inside space-y-1 text-xs text-zinc-600">
                <li>Abra o link do sistema no navegador <strong>Safari</strong>.</li>
                <li>Toque no botão <strong>Compartilhar</strong> (quadrado com seta para cima, na barra inferior).</li>
                <li>Role para baixo e toque em <strong>"Adicionar à Tela de Início"</strong>.</li>
                <li>Toque em <strong>Adicionar</strong> no canto superior direito.</li>
              </ol>
            </div>
          </div>
          <div class="flex justify-end mt-5">
            <button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Entendi</button>
          </div>
        </div>
      `, 'max-w-lg');
    }

    // =========================================================================
    // AUTO-GENERATION OF MONTHLY CLASSES
    // =========================================================================
    function generateClassesForStudentMonth(student, ym) {
      if (!student || student.status !== 'Ativo' || !student.weekdays || student.weekdays.length === 0) return 0;
      const [y, m] = ym.split('-').map(n => parseInt(n, 10));
      const daysInMonth = new Date(y, m, 0).getDate();
      let created = 0;
      for (let d = 1; d <= daysInMonth; d++) {
        const dt = new Date(y, m - 1, d, 12, 0, 0);
        if (student.weekdays.includes(dt.getDay())) {
          const iso = `${ym}-${String(d).padStart(2, '0')}`;
          if (iso < getTodayStr() || (student.enrolledAt && iso < student.enrolledAt)) continue;
          const exists = state.attendance.some(a => a.studentId === student.id && a.date === iso && (a.time === student.classTime || a.id === 'att_' + student.id + '_' + iso));
          if (!exists) {
            state.attendance.push({
              id: `att_${student.id}_${iso}`,
              studentId: student.id,
              date: iso,
              time: student.classTime,
              status: 'Agendada',
              note: `Aula regular de ${student.instrument}`
            });
            created++;
          }
        }
      }
      return created;
    }

    function generateAllClassesForMonth(ym = state.settings.currentMonth) {
      let total = 0;
      state.students.filter(s => s.status === 'Ativo').forEach(s => {
        total += generateClassesForStudentMonth(s, ym);
      });
      if (total > 0) {
        saveState();
        showToast(`${total} aula(s) gerada(s) automaticamente para ${formatMonthLabel(ym)}!`);
        render();
      } else {
        showToast(`Todas as aulas de ${formatMonthLabel(ym)} já estão na agenda.`, 'info');
      }
    }

    // =========================================================================
    // HELPERS
    // =========================================================================
    function formatCurrency(val) {
      return Number(val || 0).toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' });
    }

    function formatDateBR(iso) {
      if (!iso) return '—';
      const [y, m, d] = iso.split('-');
      return `${d}/${m}/${y}`;
    }

    function formatMonthLabel(ym) {
      const months = ['Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho', 'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'];
      const [y, m] = ym.split('-');
      return `${months[parseInt(m, 10) - 1]} / ${y}`;
    }

    function getWeekdayShort(id) {
      if (id === 0) return 'Dom';
      const found = WEEKDAYS.find(w => w.id === id);
      return found ? found.short : '';
    }

    function getWeekdayFull(id) {
      if (id === 0) return 'Domingo';
      const found = WEEKDAYS.find(w => w.id === id);
      return found ? found.full : '';
    }

    function getAccountName(accId) {
      const acc = state.accounts.find(a => a.id === accId);
      return acc ? acc.name : '—';
    }

    function getNextClassDates(student, count = 4) {
      if (!student || !student.weekdays || student.weekdays.length === 0) return [];
      const results = [];
      const base = new Date(getTodayStr() + 'T12:00:00');
      for (let offset = 0; offset < 45 && results.length < count; offset++) {
        const d = new Date(base);
        d.setDate(base.getDate() + offset);
        const jsDay = d.getDay();
        if (student.weekdays.includes(jsDay)) {
          const iso = [d.getFullYear(), String(d.getMonth()+1).padStart(2,'0'), String(d.getDate()).padStart(2,'0')].join('-');
          results.push({
            date: iso,
            weekdayId: jsDay,
            weekdayName: getWeekdayFull(jsDay),
            isToday: iso === getTodayStr(),
            time: student.classTime,
            room: student.room
          });
        }
      }
      return results;
    }

    function getPaymentBadge(status) {
      if (status === 'Pago') {
        return `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-emerald-50 text-emerald-700 border border-emerald-200"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>Pago</span>`;
      }
      if (status === 'Atrasado') {
        return `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-rose-50 text-rose-700 border border-rose-200"><span class="w-1.5 h-1.5 rounded-full bg-rose-500"></span>Atrasado</span>`;
      }
      return `<span class="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-xs font-medium bg-amber-50 text-amber-700 border border-amber-200"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>Pendente</span>`;
    }

    function showToast(message, type = 'success') {
      const container = document.getElementById('toast-container');
      const id = 'toast_' + Date.now();
      const colors = {
        success: 'bg-zinc-900 text-amber-300 border-brand-500/40',
        error: 'bg-rose-600 text-white border-rose-700',
        info: 'bg-brand-600 text-white border-brand-700'
      };
      const el = document.createElement('div');
      el.id = id;
      el.className = `pointer-events-auto flex items-center justify-between gap-3 px-4 py-3 rounded-xl shadow-lg border text-sm font-medium fade-in ${colors[type] || colors.success}`;
      if (busy && type === 'success') return;
      el.innerHTML = `<span></span><button onclick="document.getElementById(decodeURIComponent('${encodeAction(id)}'))?.remove()" class="opacity-70 hover:opacity-100">&times;</button>`;
      el.querySelector('span').textContent = message;
      container.appendChild(el);
      setTimeout(() => el.remove(), 3800);
    }

    function openModal(html, maxWidthClass = 'max-w-2xl') {
      const backdrop = document.getElementById('modal-backdrop');
      const content = document.getElementById('modal-content');
      content.className = `bg-white rounded-2xl shadow-2xl border border-zinc-200 w-full ${maxWidthClass} max-h-[90vh] overflow-y-auto fade-in`;
      content.innerHTML = html;
      backdrop.classList.remove('hidden');
      if (window.lucide) lucide.createIcons();
    }

    function closeModal() {
      document.getElementById('modal-backdrop').classList.add('hidden');
    }

    document.getElementById('modal-backdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modal-backdrop') closeModal();
    });

    function copyText(text, label = 'Copiado!') {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(() => showToast(label)).catch(() => fallbackCopy(text, label));
      } else {
        fallbackCopy(text, label);
      }
    }

    function fallbackCopy(text, label) {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); showToast(label); } catch (e) {}
      document.body.removeChild(ta);
    }

    function copyStudentInvite(studentId) {
      const usr = state.users.find(u => u.studentId === studentId);
      if (!usr || !availablePortalCode(usr.accessCode)) return showToast('Salve o código do aluno primeiro.', 'error');
      copyText('Acesse o portal da escola em ' + location.origin + location.pathname + '. Seu código é ' + usr.accessCode + '. A escola informa a senha inicial.');
    }

    // =========================================================================
    // RENDER: LOGIN / SIGNUP SCREEN
    // =========================================================================
    function renderAuthScreen() {
      
      return `
        <div class="min-h-screen flex flex-col lg:flex-row bg-zinc-950">
          <div class="lg:w-5/12 bg-gradient-to-b from-black via-zinc-950 to-zinc-900 text-white p-8 lg:p-12 flex flex-col justify-between relative overflow-hidden border-b lg:border-b-0 lg:border-r border-brand-500/20">
            <div class="absolute -top-24 -right-24 w-72 h-72 bg-brand-500/15 rounded-full blur-3xl"></div>
            <div class="relative z-10">
              <div class="flex items-center gap-4 mb-8">
                <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Cassimiro Music & Co." class="w-16 h-16 rounded-full object-cover border-2 border-brand-500 shadow-lg shadow-brand-500/20" />
                <div>
                  <span class="text-xl font-bold tracking-tight block text-white">${escapeHtml(state.settings.schoolName)}</span>
                  <span class="text-xs text-brand-400 font-medium block mt-0.5">Referência no ensino musical • Desde 2015</span>
                </div>
              </div>
              <h1 class="text-3xl lg:text-4xl font-bold leading-tight mb-4 text-white">Portal da Escola de Música</h1>
              <p class="text-zinc-300 text-sm lg:text-base leading-relaxed max-w-md">
                ${escapeHtml(state.settings.schoolSubtitle)}. Acesse com seu <strong class="text-brand-400">login e senha</strong> para acompanhar mensalidades, aulas, avisos e agenda.
              </p>
              <button onclick="openInstallGuideModal()" class="mt-5 inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-zinc-900 hover:bg-zinc-800 border border-brand-500/40 text-xs font-semibold text-brand-300 transition">
                <i data-lucide="smartphone" class="w-4 h-4"></i>
                <span>Como instalar no celular (Android / iPhone)</span>
              </button>
            </div>


          </div>

          <div class="lg:w-7/12 flex items-center justify-center p-6 sm:p-12 bg-zinc-100">
            <div class="w-full max-w-md bg-white rounded-2xl shadow-lg border border-zinc-200 p-6 sm:p-8">
                <div>
                  <h2 class="text-2xl font-bold text-zinc-900 mb-1">Acesse sua conta</h2>
                  <p class="text-sm text-zinc-500 mb-6">Entre com o código e a senha informados pela escola.</p>
                  <form onsubmit="handleLogin(event)" class="space-y-4">
                    <div>
                      <label class="block text-sm font-medium text-zinc-700 mb-1">Código de acesso</label>
                      <input id="login-code" type="text" required maxlength="30" autocapitalize="characters" spellcheck="false" autocomplete="username" placeholder="Seu código" class="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:ring-2 focus:ring-brand-500 text-sm font-mono" />
                    </div>
                    <div>
                      <label class="block text-sm font-medium text-zinc-700 mb-1">Senha</label>
                      <input id="login-password" type="password" required autocomplete="current-password" placeholder="••••••••" value="" class="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 focus:outline-none focus:ring-2 focus:ring-brand-500 text-sm" />
                    </div>
                    <button type="submit" class="w-full py-2.5 px-4 bg-zinc-950 hover:bg-zinc-800 text-brand-400 font-semibold rounded-xl shadow-sm transition flex items-center justify-center gap-2 text-sm border border-brand-500/40">
                      <span>Entrar no Sistema</span>
                      <i data-lucide="arrow-right" class="w-4 h-4"></i>
                    </button>
                  </form>
                </div>
              <p class="mt-4 text-xs text-zinc-500">Esqueceu a senha? Peça uma nova à administração da escola.</p>

              <div class="mt-6 pt-5 border-t border-zinc-100 text-center">
                <p class="text-xs text-zinc-400">${escapeHtml(state.settings.schoolName)} • ${escapeHtml(formatDateBR(getTodayStr()))}</p>
                <p class="text-[11px] text-zinc-400 mt-1">Desenvolvido por <span class="font-semibold text-zinc-600">Bertolini Tools</span></p>
              </div>
            </div>
          </div>
        </div>
      `;
    }

    // =========================================================================
    // ADMIN: NAVIGATION & LAYOUT
    // =========================================================================
    function renderAdminLayout() {
      const navItems = [
        { id: 'dashboard', label: 'Visão Geral', icon: 'layout-dashboard' },
        { id: 'students', label: 'Alunos e Logins', icon: 'users' },
        { id: 'teachers', label: 'Professores', icon: 'graduation-cap' },
        { id: 'schedule', label: 'Agenda e Aulas', icon: 'calendar-days' },
        { id: 'finance', label: 'Financeiro', icon: 'wallet' },
        { id: 'notices', label: 'Painel de Avisos', icon: 'megaphone' },
        { id: 'settings', label: 'Configurações', icon: 'settings' },
        ...(currentUser.role === 'superadmin' ? [{ id: 'support', label: 'BertoliniTools', icon: 'shield-check' }] : [])
      ];

      let contentHtml = '';
      if (activeTab === 'dashboard') contentHtml = renderAdminDashboard();
      else if (activeTab === 'students') contentHtml = renderAdminStudents();
      else if (activeTab === 'teachers') contentHtml = renderAdminTeachers();
      else if (activeTab === 'schedule') contentHtml = renderAdminSchedule();
      else if (activeTab === 'finance') contentHtml = renderAdminFinance();
      else if (activeTab === 'notices') contentHtml = renderAdminNotices();
      else if (activeTab === 'settings') contentHtml = renderAdminSettings();
      else if (activeTab === 'support' && currentUser.role === 'superadmin') contentHtml = renderSuperadminPanel();

      return `
        <div class="min-h-screen flex bg-zinc-50">
          <aside class="hidden lg:flex lg:w-64 lg:flex-col bg-zinc-950 text-zinc-300 fixed inset-y-0 left-0 z-30 border-r border-zinc-800">
            <div class="p-5 flex items-center gap-3 border-b border-zinc-800">
              <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Logo" class="w-10 h-10 rounded-full object-cover border border-brand-500 shrink-0" />
              <div class="min-w-0">
                <p class="text-sm font-bold text-white truncate">${escapeHtml(state.settings.schoolName)}</p>
                <p class="text-[11px] text-brand-400 truncate">Painel Administrativo</p>
              </div>
            </div>
            <nav class="flex-1 p-3 space-y-1 overflow-y-auto">
              ${navItems.map(item => `
                <button onclick="activeTab=decodeURIComponent('${encodeAction(item.id)}'); render()" class="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${activeTab === item.id ? 'bg-brand-500 text-black font-semibold shadow-sm' : 'text-zinc-300 hover:bg-zinc-900 hover:text-white'}">
                  <i data-lucide="${escapeHtml(item.icon)}" class="w-4 h-4"></i>
                  <span>${escapeHtml(item.label)}</span>
                </button>
              `).join('')}
            </nav>
            <div class="p-4 border-t border-zinc-800 space-y-2">
              <button onclick="openInstallGuideModal()" class="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-brand-500/30 text-xs font-medium text-brand-300 transition">
                <i data-lucide="smartphone" class="w-3.5 h-3.5"></i>
                <span>Instalar App no Celular</span>
              </button>
              <button onclick="logout()" class="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-xs font-medium text-zinc-200 transition">
                <i data-lucide="log-out" class="w-3.5 h-3.5"></i>
                <span>Sair (${escapeHtml(currentUser.accessCode)})</span>
              </button>
            </div>
          </aside>

          <div class="flex-1 lg:pl-64 flex flex-col min-w-0">
            <header class="lg:hidden bg-zinc-950 text-white px-4 py-3 flex items-center justify-between sticky top-0 z-20 border-b border-zinc-800">
              <div class="flex items-center gap-2.5">
                <button onclick="mobileMenuOpen=true; render()" class="p-2 rounded-lg bg-zinc-900 text-brand-400 border border-zinc-800" title="Abrir Menu">
                  <i data-lucide="menu" class="w-5 h-5"></i>
                </button>
                <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Logo" class="w-8 h-8 rounded-full object-cover border border-brand-500" />
                <span class="font-bold text-sm truncate">${escapeHtml(state.settings.schoolName)}</span>
              </div>
              <div class="flex items-center gap-2">
                <button onclick="openInstallGuideModal()" class="p-2 rounded-lg bg-zinc-900 text-brand-400" title="Instalar App">
                  <i data-lucide="smartphone" class="w-4 h-4"></i>
                </button>
                <button onclick="logout()" class="p-2 rounded-lg bg-zinc-900 text-zinc-200" title="Sair">
                  <i data-lucide="log-out" class="w-4 h-4"></i>
                </button>
              </div>
            </header>

            ${mobileMenuOpen ? `
              <div class="lg:hidden fixed inset-0 z-50 flex">
                <div onclick="mobileMenuOpen=false; render()" class="fixed inset-0 bg-black/70 backdrop-blur-xs"></div>
                <aside class="relative w-72 max-w-[82vw] bg-zinc-950 text-zinc-200 h-full flex flex-col border-r border-zinc-800 shadow-2xl z-10 fade-in">
                  <div class="p-4 flex items-center justify-between border-b border-zinc-800">
                    <div class="flex items-center gap-2.5 min-w-0">
                      <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Logo" class="w-9 h-9 rounded-full object-cover border border-brand-500 shrink-0" />
                      <div class="min-w-0">
                        <p class="text-sm font-bold text-white truncate">${escapeHtml(state.settings.schoolName)}</p>
                        <p class="text-[11px] text-brand-400">Menu Principal</p>
                      </div>
                    </div>
                    <button onclick="mobileMenuOpen=false; render()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-900"><i data-lucide="x" class="w-5 h-5"></i></button>
                  </div>
                  <nav class="flex-1 p-3 space-y-1 overflow-y-auto">
                    ${navItems.map(item => `
                      <button onclick="activeTab=decodeURIComponent('${encodeAction(item.id)}'); mobileMenuOpen=false; render()" class="w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${activeTab === item.id ? 'bg-brand-500 text-black font-semibold' : 'text-zinc-300 hover:bg-zinc-900'}">
                        <i data-lucide="${escapeHtml(item.icon)}" class="w-4 h-4"></i>
                        <span>${escapeHtml(item.label)}</span>
                      </button>
                    `).join('')}
                  </nav>
                  <div class="p-4 border-t border-zinc-800 space-y-2">
                    <button onclick="mobileMenuOpen=false; openInstallGuideModal()" class="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-900 border border-brand-500/30 text-xs font-medium text-brand-300">
                      <i data-lucide="smartphone" class="w-3.5 h-3.5"></i><span>Instalar App</span>
                    </button>
                    <button onclick="logout()" class="w-full flex items-center justify-center gap-2 py-2 px-3 rounded-lg bg-zinc-900 border border-zinc-700 text-xs font-medium text-zinc-200">
                      <i data-lucide="log-out" class="w-3.5 h-3.5"></i><span>Sair (${escapeHtml(currentUser.accessCode)})</span>
                    </button>
                  </div>
                </aside>
              </div>
            ` : ''}

            <main class="flex-1 p-4 sm:p-6 lg:p-8 max-w-7xl w-full mx-auto">
              ${contentHtml}
            </main>
            <footer class="py-4 px-6 text-center text-[11px] text-zinc-400 border-t border-zinc-200/70">
              Desenvolvido por <span class="font-semibold text-zinc-600">Bertolini Tools</span>
            </footer>
          </div>
        </div>
      `;
    }

    // =========================================================================
    // ADMIN: DASHBOARD
    // =========================================================================
    function renderAdminDashboard() {
      const totalPaid = state.payments.filter(p => p.status === 'Pago' && p.paidAt?.startsWith(state.settings.currentMonth)).reduce((s, p) => s + p.amount, 0);
      const monthExpensesPaid = state.expenses.filter(e => e.status === 'Pago' && e.paidAt?.startsWith(state.settings.currentMonth)).reduce((s, e) => s + e.amount, 0);
      const totalAccountsBalance = state.accounts.reduce((s, a) => s + Number(a.balance || 0), 0);
      const activeStudents = state.students.filter(s => s.status === 'Ativo');
      const todayJsDay = new Date(getTodayStr() + 'T12:00:00').getDay();
      const todaysAttIds = new Set(state.attendance.filter(a => a.date === getTodayStr()).map(a => a.studentId));
      const todaysStudents = activeStudents.filter(s => (s.weekdays || []).includes(todayJsDay) || todaysAttIds.has(s.id));
      const overduePayments = state.payments.filter(p => paymentStatus(p) === 'Atrasado').sort((a,b) => a.dueDate.localeCompare(b.dueDate));

      return `
        <div class="space-y-6 fade-in">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 class="text-2xl font-bold text-zinc-900">Visão Geral</h1>
              <p class="text-sm text-zinc-500">Resumo de ${escapeHtml(formatMonthLabel(state.settings.currentMonth))} • Hoje é ${escapeHtml(getWeekdayFull(todayJsDay))}, ${escapeHtml(formatDateBR(getTodayStr()))}</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <button onclick="openNoticeModal()" class="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-zinc-800 text-sm font-semibold transition">
                <i data-lucide="megaphone" class="w-4 h-4 text-brand-700"></i>
                <span>Novo Aviso</span>
              </button>
              <button onclick="openStudentModal()" class="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold shadow-sm border border-brand-500/30 transition">
                <i data-lucide="user-plus" class="w-4 h-4"></i>
                <span>Novo Aluno</span>
              </button>
            </div>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-3">
                <span class="text-xs font-semibold uppercase tracking-wider text-zinc-400">Saldo em Contas</span>
                <span class="w-9 h-9 rounded-xl bg-brand-50 text-brand-700 flex items-center justify-center"><i data-lucide="landmark" class="w-4 h-4"></i></span>
              </div>
              <p class="text-2xl font-bold text-zinc-900">${escapeHtml(formatCurrency(totalAccountsBalance))}</p>
              <p class="text-xs text-zinc-500 mt-1">${escapeHtml(state.accounts.length)} conta(s) ativa(s)</p>
            </div>

            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-3">
                <span class="text-xs font-semibold uppercase tracking-wider text-zinc-400">Recebido no Mês</span>
                <span class="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center"><i data-lucide="trending-up" class="w-4 h-4"></i></span>
              </div>
              <p class="text-2xl font-bold text-emerald-600">${escapeHtml(formatCurrency(totalPaid))}</p>
              <p class="text-xs text-zinc-500 mt-1">Despesas pagas: ${escapeHtml(formatCurrency(monthExpensesPaid))}</p>
            </div>

            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-3">
                <span class="text-xs font-semibold uppercase tracking-wider text-zinc-400">Lucro / Caixa Mês</span>
                <span class="w-9 h-9 rounded-xl bg-zinc-100 text-zinc-800 flex items-center justify-center"><i data-lucide="scale" class="w-4 h-4"></i></span>
              </div>
              <p class="text-2xl font-bold ${(totalPaid - monthExpensesPaid) >= 0 ? 'text-zinc-900' : 'text-rose-600'}">${escapeHtml(formatCurrency(totalPaid - monthExpensesPaid))}</p>
              <p class="text-xs text-zinc-500 mt-1">Entradas − Saídas pagas</p>
            </div>

            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-3">
                <span class="text-xs font-semibold uppercase tracking-wider text-zinc-400">Alunos Ativos</span>
                <span class="w-9 h-9 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center"><i data-lucide="users" class="w-4 h-4"></i></span>
              </div>
              <p class="text-2xl font-bold text-zinc-900">${escapeHtml(activeStudents.length)}</p>
              <p class="text-xs text-zinc-500 mt-1">${escapeHtml(todaysStudents.length)} aula(s) hoje (${escapeHtml(getWeekdayShort(todayJsDay))})</p>
            </div>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <div class="lg:col-span-2 bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <h3 class="text-base font-bold text-zinc-900">Fluxo Financeiro</h3>
              <p class="text-xs text-zinc-500 mb-4">Receitas vs. Despesas pagas</p>
              <div class="relative h-64"><canvas id="revenueChart"></canvas></div>
            </div>

            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <h3 class="text-base font-bold text-zinc-900 mb-1">Alunos por Instrumento</h3>
              <p class="text-xs text-zinc-500 mb-4">Distribuição das turmas ativas</p>
              <div class="relative h-64"><canvas id="instrumentsChart"></canvas></div>
            </div>
          </div>

          <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-4">
                <h3 class="text-base font-bold text-zinc-900">Aulas de Hoje (${escapeHtml(getWeekdayFull(todayJsDay))})</h3>
                <button onclick="activeTab='schedule'; render()" class="text-xs font-semibold text-brand-700 hover:underline">Ver agenda</button>
              </div>
              ${todaysStudents.length === 0 ? `<p class="text-sm text-zinc-500 py-6 text-center">Nenhuma aula regular hoje.</p>` : `
                <div class="space-y-3">
                  ${todaysStudents.map(s => `
                    <div class="flex items-center justify-between p-3 rounded-xl bg-zinc-50 border border-zinc-200/70">
                      <div class="flex items-center gap-3 min-w-0">
                        <div class="px-2.5 py-1.5 rounded-lg bg-zinc-950 text-brand-400 text-xs font-bold">${escapeHtml(s.classTime)}</div>
                        <div class="min-w-0">
                          <p class="text-sm font-semibold text-zinc-900 truncate">${escapeHtml(s.name)}</p>
                          <p class="text-xs text-zinc-500 truncate">${escapeHtml(s.instrument)} • ${escapeHtml(s.teacher)}</p>
                        </div>
                      </div>
                      <button onclick="openAttendanceModal(decodeURIComponent('${encodeAction(s.id)}'), decodeURIComponent('${encodeAction(getTodayStr())}'))" class="px-3 py-1.5 rounded-lg bg-white border border-zinc-200 hover:border-brand-500 text-xs font-semibold text-zinc-700">Presença</button>
                    </div>
                  `).join('')}
                </div>
              `}
            </div>

            <div class="bg-white p-5 rounded-2xl border border-zinc-200 shadow-sm">
              <div class="flex items-center justify-between mb-4">
                <h3 class="text-base font-bold text-zinc-900">Mensalidades Pendentes / Atrasadas</h3>
                <button onclick="activeTab='finance'; render()" class="text-xs font-semibold text-brand-700 hover:underline">Ir para Financeiro</button>
              </div>
              ${overduePayments.length === 0 ? `<p class="text-sm text-emerald-600 py-6 text-center font-medium">Todas as mensalidades estão em dia!</p>` : `
                <div class="space-y-3">
                  ${overduePayments.map(p => {
                    const stu = state.students.find(s => s.id === p.studentId);
                    if (!stu) return '';
                    return `
                      <div class="flex items-center justify-between p-3 rounded-xl bg-zinc-50 border border-zinc-200/70 gap-2">
                        <div class="min-w-0">
                          <div class="flex items-center gap-2">
                            <p class="text-sm font-semibold text-zinc-900 truncate">${escapeHtml(stu.name)}</p>
                            ${getPaymentBadge(paymentStatus(p))}
                          </div>
                          <p class="text-xs text-zinc-500 mt-0.5">Venc.: ${escapeHtml(formatDateBR(p.dueDate))} • ${escapeHtml(formatCurrency(p.amount))}</p>
                        </div>
                        <button onclick="openMarkPaidModal(decodeURIComponent('${encodeAction(p.id)}'))" class="shrink-0 px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold">Dar Baixa</button>
                      </div>
                    `;
                  }).join('')}
                </div>
              `}
            </div>
          </div>
        </div>
      `;
    }

    // =========================================================================
    // ADMIN: STUDENTS & ACCESS CODES
    // =========================================================================
    function renderAdminStudents() {
      const filtered = state.students.filter(s => {
        const matchSearch = s.name.toLowerCase().includes(studentSearch.toLowerCase()) ||
          s.instrument.toLowerCase().includes(studentSearch.toLowerCase()) ||
          (s.accessCode || '').toLowerCase().includes(studentSearch.toLowerCase());
        const matchStatus = studentStatusFilter === 'Todos' || s.status === studentStatusFilter;
        return matchSearch && matchStatus;
      });

      return `
        <div class="space-y-6 fade-in">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 class="text-2xl font-bold text-zinc-900">Alunos e Logins</h1>
              <p class="text-sm text-zinc-500">Cadastre, edite ou remova alunos, defina dias da semana e gere aulas automaticamente.</p>
            </div>
            <button onclick="openStudentModal()" class="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold shadow-sm border border-brand-500/30 transition">
              <i data-lucide="user-plus" class="w-4 h-4"></i>
              <span>Cadastrar Aluno</span>
            </button>
          </div>

          <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm flex flex-col sm:flex-row gap-3">
            <div class="relative flex-1">
              <i data-lucide="search" class="w-4 h-4 text-zinc-400 absolute left-3.5 top-1/2 -translate-y-1/2"></i>
              <input type="text" value="${escapeHtml(studentSearch)}" oninput="studentSearch=this.value; renderStudentsTableOnly()" placeholder="Buscar por nome, instrumento ou login..." class="w-full pl-10 pr-4 py-2 rounded-xl border border-zinc-200 focus:outline-none focus:ring-2 focus:ring-brand-500 text-sm" />
            </div>
            <select onchange="studentStatusFilter=this.value; render()" class="px-3.5 py-2 rounded-xl border border-zinc-200 text-sm bg-white">
              <option value="Todos" ${studentStatusFilter === 'Todos' ? 'selected' : ''}>Todos os Status</option>
              <option value="Ativo" ${studentStatusFilter === 'Ativo' ? 'selected' : ''}>Ativos</option>
              <option value="Trancado" ${studentStatusFilter === 'Trancado' ? 'selected' : ''}>Trancados</option>
            </select>
          </div>

          <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse">
                <thead>
                  <tr class="bg-zinc-50 border-b border-zinc-200 text-xs font-semibold uppercase tracking-wider text-zinc-500">
                    <th class="py-3.5 px-4">Aluno / Login</th>
                    <th class="py-3.5 px-4">Curso e Professor</th>
                    <th class="py-3.5 px-4">Dias e Carga</th>
                    <th class="py-3.5 px-4">Mensalidade</th>
                    <th class="py-3.5 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody id="students-tbody" class="divide-y divide-zinc-100 text-sm">
                  ${renderStudentsRows(filtered)}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    }

    function renderStudentsRows(list) {
      if (list.length === 0) return `<tr><td colspan="5" class="py-10 text-center text-zinc-500">Nenhum aluno encontrado.</td></tr>`;
      return list.map(s => {
        const userAcc = state.users.find(u => u.studentId === s.id);
        const curPay = state.payments.find(p => p.studentId === s.id && p.month === state.settings.currentMonth && p.type !== 'extra');
        const daysLabel = (s.weekdays || []).map(getWeekdayShort).join(', ');
        return `
          <tr class="hover:bg-zinc-50/70 transition">
            <td class="py-3.5 px-4">
              <div class="flex items-center gap-2">
                <span class="font-semibold text-zinc-900">${escapeHtml(s.name)}</span>
                ${s.status === 'Trancado' ? '<span class="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-zinc-200 text-zinc-600">Trancado</span>' : ''}
              </div>
              <div class="text-xs text-zinc-500">${escapeHtml(s.phone)}</div>
              ${userAcc ? `
                <div class="mt-1 inline-flex items-center gap-1.5 text-[11px] text-brand-800 bg-brand-50 border border-brand-200 px-2 py-0.5 rounded-md font-mono font-semibold">
                  <span>${escapeHtml(userAcc.accessCode)}</span>
                </div>
              ` : ''}
            </td>
            <td class="py-3.5 px-4">
              <div class="font-medium text-zinc-800">${escapeHtml(s.instrument)}</div>
              <div class="text-xs text-zinc-500">${escapeHtml(s.teacher)} • ${escapeHtml(s.room || 'Sala 01')}</div>
            </td>
            <td class="py-3.5 px-4">
              <div class="font-medium text-zinc-800">${escapeHtml(daysLabel)} às ${escapeHtml(s.classTime)}</div>
              <div class="text-xs text-zinc-500">${escapeHtml(s.daysPerWeek)}x/sem • ${escapeHtml(s.classesPerMonth)} aulas/mês</div>
            </td>
            <td class="py-3.5 px-4">
              <div class="font-semibold text-zinc-900 mb-1">${escapeHtml(formatCurrency(s.monthlyFee))} <span class="text-xs font-normal text-zinc-400">(dia ${escapeHtml(s.dueDay)})</span></div>
              ${curPay ? getPaymentBadge(paymentStatus(curPay)) : '<span class="text-xs text-zinc-400">Sem fatura</span>'}
            </td>
            <td class="py-3.5 px-4 text-right">
              <div class="inline-flex items-center gap-1">
                ${signedUser.role === 'admin' ? `<button onclick="openStudentPassword(decodeURIComponent('${encodeAction(s.id)}'))" title="Definir senha do aluno" class="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="key-round" class="w-4 h-4"></i></button>` : ''}
                <button onclick="copyStudentInvite(decodeURIComponent('${encodeAction(s.id)}'))" title="Copiar convite WhatsApp" class="p-2 rounded-lg text-zinc-500 hover:text-emerald-600 hover:bg-emerald-50"><i data-lucide="copy" class="w-4 h-4"></i></button>
                <button onclick="impersonateUserByStudent(decodeURIComponent('${encodeAction(s.id)}'))" title="Ver como este aluno" class="p-2 rounded-lg text-zinc-500 hover:text-brand-700 hover:bg-brand-50"><i data-lucide="eye" class="w-4 h-4"></i></button>
                <button onclick="openStudentModal(decodeURIComponent('${encodeAction(s.id)}'))" title="Editar aluno" class="p-2 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                <button onclick="confirmDeleteStudent(decodeURIComponent('${encodeAction(s.id)}'))" title="Remover aluno" class="p-2 rounded-lg text-zinc-500 hover:text-rose-600 hover:bg-rose-50"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
              </div>
            </td>
          </tr>
        `;
      }).join('');
    }

    function renderStudentsTableOnly() {
      const tbody = document.getElementById('students-tbody');
      if (!tbody) return;
      const filtered = state.students.filter(s => {
        const matchSearch = s.name.toLowerCase().includes(studentSearch.toLowerCase()) ||
          s.instrument.toLowerCase().includes(studentSearch.toLowerCase()) ||
          (s.accessCode || '').toLowerCase().includes(studentSearch.toLowerCase());
        const matchStatus = studentStatusFilter === 'Todos' || s.status === studentStatusFilter;
        return matchSearch && matchStatus;
      });
      tbody.innerHTML = renderStudentsRows(filtered);
      if (window.lucide) lucide.createIcons();
    }

    function impersonateUserByStudent(studentId) {
      const student = state.students.find(s => s.id === studentId);
      if (student) previewUser({id: 'preview:' + studentId, studentId, name: student.name, role: 'student'});
    }

    function activeTeacherNames() {
      return [...new Set(state.users
        .filter(user => user.role === 'teacher' && !user.disabled && user.teacherName?.trim())
        .map(user => user.teacherName))]
        .sort((a, b) => a.localeCompare(b, 'pt-BR'));
    }

    function openStudentModal(studentId = null) {
      const stu = studentId ? state.students.find(s => s.id === studentId) : null;
      const userAcc = stu ? state.users.find(u => u.studentId === stu.id) : null;
      const selectedDays = stu ? (stu.weekdays || []) : [1];
      const defaultCode = userAcc?.accessCode || stu?.accessCode || '';
      const instrumentsList = Array.from(new Set([...state.settings.instruments, ...(stu ? [stu.instrument] : [])]));
      const teachersList = activeTeacherNames();
      const previousTeacherUnavailable = Boolean(stu?.teacher && !teachersList.includes(stu.teacher));
      const roomsList = Array.from(new Set([...state.settings.rooms, ...(stu && stu.room ? [stu.room] : [])]));

      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-4 border-b border-zinc-100 mb-5">
            <div>
              <h3 class="text-lg font-bold text-zinc-900">${stu ? 'Editar Aluno e Login' : 'Cadastrar Novo Aluno'}</h3>
              <p class="text-xs text-zinc-500">Ao salvar, o sistema gera automaticamente as aulas do mês nos dias selecionados.</p>
            </div>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveStudentForm(event, decodeURIComponent('${encodeAction(studentId || '')}'))" class="space-y-4">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Nome Completo *</label>
                <input id="f-name" type="text" required value="${stu ? escapeHtml(stu.name) : ''}" placeholder="Ex: Rafaela Ribeiro" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Telefone / WhatsApp</label>
                <input id="f-phone" type="text" value="${stu ? escapeHtml(stu.phone) : ''}" placeholder="(43) 99999-9999" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
            </div>

            <div class="p-4 rounded-xl bg-brand-50/70 border border-brand-200 space-y-3">
              <p class="text-xs font-bold text-zinc-900 uppercase tracking-wider flex items-center gap-1.5">
                <i data-lucide="key-round" class="w-3.5 h-3.5 text-brand-700"></i> Acesso ao portal do aluno
              </p>
              <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label class="block text-xs font-medium text-zinc-700 mb-1">Código de acesso</label>
                  <input id="f-code" type="text" required pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{2,29}" maxlength="30" autocapitalize="characters" value="${escapeHtml(defaultCode)}" placeholder="Ex.: ANA2027" class="w-full px-3 py-2 rounded-xl border border-zinc-300 bg-white text-sm font-mono" />
                </div>
                <div>
                  
                </div>
              </div>
            </div>

            <div class="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Instrumento / Curso</label>
                <select id="f-instrument" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  ${instrumentsList.map(i => `<option value="${escapeHtml(i)}" ${stu && stu.instrument === i ? 'selected' : ''}>${escapeHtml(i)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Professor</label>
                <select id="f-teacher" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  <option value="">${previousTeacherUnavailable ? 'Manter vínculo anterior' : 'Selecione um professor'}</option>
                  ${teachersList.map(t => `<option value="${escapeHtml(t)}" ${stu && stu.teacher === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
                </select>
                ${previousTeacherUnavailable ? `<p class="mt-1 text-xs text-amber-700">Vínculo anterior: ${escapeHtml(stu.teacher)}. Este professor não está ativo na lista.</p>` :
                  !teachersList.length ? '<p class="mt-1 text-xs text-zinc-500">Cadastre um professor na área Professores para selecioná-lo aqui.</p>' : ''}
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Sala</label>
                <select id="f-room" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  ${roomsList.map(r => `<option value="${escapeHtml(r)}" ${stu && stu.room === r ? 'selected' : ''}>${escapeHtml(r)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Status</label>
                <select id="f-status" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  <option value="Ativo" ${!stu || stu.status === 'Ativo' ? 'selected' : ''}>Ativo</option>
                  <option value="Trancado" ${stu && stu.status === 'Trancado' ? 'selected' : ''}>Trancado</option>
                </select>
              </div>
            </div>

            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-2">Dias de Aula na Semana *</label>
              <div class="flex flex-wrap gap-2">
                ${WEEKDAYS.map(w => `
                  <label class="cursor-pointer">
                    <input type="checkbox" name="f-weekdays" value="${escapeHtml(w.id)}" ${selectedDays.includes(w.id) ? 'checked' : ''} onchange="syncClassesCount()" class="peer sr-only" />
                    <span class="inline-block px-3.5 py-1.5 rounded-xl border border-zinc-300 text-xs font-semibold text-zinc-600 peer-checked:bg-zinc-950 peer-checked:text-brand-400 peer-checked:border-zinc-950 transition">${escapeHtml(w.short)}</span>
                  </label>
                `).join('')}
              </div>
            </div>

            <div class="grid grid-cols-2 sm:grid-cols-4 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Horário</label>
                <input id="f-time" type="time" required value="${stu ? escapeHtml(stu.classTime) : '15:00'}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Aulas / Mês</label>
                <input id="f-classes-month" type="number" min="1" max="24" required value="${stu ? escapeHtml(stu.classesPerMonth) : 4}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Mensalidade (R$)</label>
                <input id="f-fee" type="number" min="0" step="10" required value="${stu ? escapeHtml(stu.monthlyFee) : 280}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Dia Vencimento</label>
                <input id="f-due" type="number" min="1" max="28" required value="${stu ? escapeHtml(stu.dueDay) : 10}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
            </div>

            <div class="flex items-center justify-end gap-3 pt-4 border-t border-zinc-100">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm font-medium text-zinc-700">Cancelar</button>
              <button type="submit" class="px-5 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold shadow-sm">${stu ? 'Salvar Alterações' : 'Cadastrar Aluno'}</button>
            </div>
          </form>
        </div>
      `);
    }

    function syncClassesCount() {
      const checked = document.querySelectorAll('input[name="f-weekdays"]:checked').length;
      const input = document.getElementById('f-classes-month');
      if (input && checked > 0) input.value = checked * 4;
    }

    async function saveStudentForm(e, studentId) {
      e.preventDefault();
      const weekdays = Array.from(document.querySelectorAll('input[name="f-weekdays"]:checked')).map(c => parseInt(c.value, 10));
      if (weekdays.length === 0) {
        showToast('Selecione pelo menos um dia de aula na semana.', 'error');
        return;
      }

      const name = document.getElementById('f-name').value.trim();
      const phone = document.getElementById('f-phone').value.trim() || '(00) 00000-0000';
      const accessCode = normalizeCode(document.getElementById('f-code').value);
      if (!availablePortalCode(accessCode)) return showToast('Use outro código de 3 a 30 letras, números, hífen ou sublinhado.', 'error');
      const instrument = document.getElementById('f-instrument').value;
      const teacherOptions = activeTeacherNames();
      const selection = document.getElementById('f-teacher').value;
      const previousTeacher = state.students.find(s => s.id === studentId)?.teacher;
      if ((selection && !teacherOptions.includes(selection)) ||
          (!selection && teacherOptions.length && (!previousTeacher || teacherOptions.includes(previousTeacher)))) {
        return showToast('Selecione um professor cadastrado e ativo.', 'error');
      }
      const teacher = selection || previousTeacher || '';
      const room = document.getElementById('f-room').value;
      const status = document.getElementById('f-status').value;
      const classTime = document.getElementById('f-time').value;
      const classesPerMonth = parseInt(document.getElementById('f-classes-month').value, 10) || 4;
      const monthlyFee = Number(document.getElementById('f-fee').value);
      const dueDay = parseInt(document.getElementById('f-due').value, 10) || 10;

      const codeConflict = state.users.find(u => accessCode && normalizeCode(u.accessCode || '') === accessCode && u.studentId !== studentId);
      if (codeConflict) {
        showToast('Este login já está em uso por outro usuário.', 'error');
        return;
      }

      let profileId;
      if (studentId) {
        const stu = state.students.find(s => s.id === studentId);
        if (stu) {
          Object.assign(stu, {
            name, phone, accessCode, instrument, teacher, room, status,
            classTime, weekdays, daysPerWeek: weekdays.length, classesPerMonth, monthlyFee, dueDay
          });
          state.attendance = state.attendance.filter(a => !(a.studentId === stu.id && a.status === 'Agendada' &&
            a.date >= getTodayStr() && a.id === 'att_' + stu.id + '_' + a.date &&
            (stu.status !== 'Ativo' || !weekdays.includes(new Date(a.date + 'T12:00:00').getDay()) || a.time !== classTime)));
          generateClassesForStudentMonth(stu, state.settings.currentMonth);
        }
        const usr = state.users.find(u => u.studentId === studentId);
        if (usr) {
          usr.name = name;
          usr.accessCode = accessCode;
        } else {
          profileId = 'u_' + crypto.randomUUID();
          state.users.push({id:profileId,name,accessCode,role:'student',studentId});
        }
        showToast('Dados do aluno atualizados e agenda sincronizada!');
      } else {
        const newStuId = 'stu_' + crypto.randomUUID();
        const newStu = {
          id: newStuId, name, phone, accessCode, instrument, teacher, room, status,
          classTime, weekdays, daysPerWeek: weekdays.length, classesPerMonth, monthlyFee, dueDay,
          enrolledAt: getTodayStr()
        };
        state.students.push(newStu);
        profileId = 'u_' + crypto.randomUUID();
        state.users.push({ id:profileId, name, accessCode, role: 'student', studentId: newStuId });
        const dueStr = dueInMonth(state.settings.currentMonth,dueDay);
        if (status === 'Ativo' && monthlyFee > 0) state.payments.push({
          type: 'regular',
          id: 'pay_' + crypto.randomUUID(), studentId: newStuId, month: state.settings.currentMonth,
          amount: monthlyFee, dueDate: dueStr, status: dueStr < getTodayStr() ? 'Atrasado' : 'Pendente',
          paidAt: null, method: null, accountId: null
        });
        generateClassesForStudentMonth(newStu, state.settings.currentMonth);
        showToast(`Aluno cadastrado! Login: ${accessCode}`);
      }

      closeModal();
      const saved = await saveState();
      render();
      if (saved && profileId) openPortalPassword(profileId);
    }

    function confirmDeleteStudent(studentId) {
      const stu = state.students.find(s => s.id === studentId);
      if (!stu) return;
      openModal(`
        <div class="p-6 text-center">
          <div class="w-12 h-12 rounded-full bg-rose-100 text-rose-600 flex items-center justify-center mx-auto mb-4"><i data-lucide="alert-triangle" class="w-6 h-6"></i></div>
          <h3 class="text-lg font-bold text-zinc-900 mb-1">Trancar ${escapeHtml(stu.name)}?</h3>
          <p class="text-sm text-zinc-500 mb-6">O aluno ficará inativo e perderá acesso ao portal. O histórico será preservado.</p>
          <div class="flex justify-center gap-3">
            <button onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm font-medium">Cancelar</button>
            <button onclick="deleteStudent(decodeURIComponent('${encodeAction(studentId)}'))" class="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-sm font-semibold">Sim, Trancar</button>
          </div>
        </div>
      `, 'max-w-md');
    }

    function deleteStudent(studentId) {
      const student = state.students.find(s => s.id === studentId);
      if (!student) return;
      student.status = 'Trancado';
      state.attendance = state.attendance.filter(a => !(a.studentId === studentId && a.status === 'Agendada' && a.date >= getTodayStr()));
      saveState();
      closeModal();
      showToast('Aluno trancado.');
      render();
    }

    // =========================================================================
    // ADMIN: TEACHERS ACCESS MANAGEMENT
    // =========================================================================
    function renderAdminTeachers() {
      const teacherUsers = state.users.filter(u => u.role === 'teacher');
      return `
        <div class="space-y-6 fade-in">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 class="text-2xl font-bold text-zinc-900">Professores e Acessos</h1>
              <p class="text-sm text-zinc-500">Cada professor entra com o login e senha definidos por você.</p>
            </div>
            <button onclick="openTeacherModal()" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold shadow-sm border border-brand-500/30">
              <i data-lucide="user-plus" class="w-4 h-4"></i>
              <span>Novo Acesso de Professor</span>
            </button>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${teacherUsers.length === 0 ? `<p class="text-sm text-zinc-500">Nenhum acesso de professor cadastrado.</p>` : teacherUsers.map(t => {
              const count = state.students.filter(s => s.teacher === t.teacherName && s.status === 'Ativo').length;
              return `
                <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5 flex flex-col justify-between">
                  <div>
                    <div class="flex items-center justify-between mb-3">
                      <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-sky-50 text-sky-700 border border-sky-200">Professor</span>
                      <span class="text-xs text-zinc-500">${escapeHtml(count)} aluno(s) ativo(s)</span>
                    </div>
                    <h3 class="text-base font-bold text-zinc-900">${escapeHtml(t.name)}</h3>
                    <div class="mt-2 inline-flex items-center gap-1.5 text-xs text-brand-800 bg-brand-50 border border-brand-200 px-2.5 py-1 rounded-lg font-mono font-semibold">
                      <span>Login: ${escapeHtml(t.accessCode)}${t.disabled ? ' · Acesso suspenso' : ''}</span>
                    </div>
                  </div>
                  <div class="flex items-center justify-end gap-2 mt-4 pt-3 border-t border-zinc-100">
                    ${signedUser.role === 'admin' ? `<button onclick="openPortalPassword(decodeURIComponent('${encodeAction(t.id)}'))" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-700">Definir senha</button>` : ''}
                    <button onclick="impersonateTeacher(decodeURIComponent('${encodeAction(t.id)}'))" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-700 hover:bg-brand-50">Ver Portal</button>
                    <button onclick="openTeacherModal(decodeURIComponent('${encodeAction(t.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                    ${t.disabled
                      ? `<button onclick="restoreTeacherAccess(decodeURIComponent('${encodeAction(t.id)}'))" class="px-2.5 py-1.5 rounded-lg text-xs font-semibold text-brand-700">Reativar</button>`
                      : `<button onclick="deleteTeacherUser(decodeURIComponent('${encodeAction(t.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600 hover:bg-rose-50"><i data-lucide="trash-2" class="w-4 h-4"></i></button>`}
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    function impersonateTeacher(userId) {
      previewUser(state.users.find(u => u.id === userId));
    }

    function openTeacherModal(userId = null) {
      const u = userId ? state.users.find(x => x.id === userId) : null;
      const defaultCode = u ? u.accessCode : '';
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">${u ? 'Editar Acesso do Professor' : 'Novo Acesso de Professor'}</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveTeacherForm(event, decodeURIComponent('${encodeAction(userId || '')}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Nome do Professor (como aparece nos alunos)</label>
              <input id="pt-name" type="text" required value="${u ? escapeHtml(u.teacherName) : ''}" placeholder="Ex: Prof. Lucas Silva" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Código de acesso</label>
                <input id="pt-code" type="text" required pattern="[A-Za-z0-9][A-Za-z0-9_\\-]{2,29}" maxlength="30" autocapitalize="characters" value="${escapeHtml(defaultCode)}" placeholder="Ex.: PROFANA" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm font-mono" />
              </div>
              <div>
                
              </div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    async function saveTeacherForm(e, userId) {
      e.preventDefault();
      const teacherName = document.getElementById('pt-name').value.trim();
      const accessCode = normalizeCode(document.getElementById('pt-code').value);
      if (!availablePortalCode(accessCode)) return showToast('Use outro código de 3 a 30 letras, números, hífen ou sublinhado.', 'error');

      const conflict = state.users.find(u => accessCode && normalizeCode(u.accessCode || '') === accessCode && u.id !== userId);
      if (conflict) {
        showToast('Este código já está em uso.', 'error');
        return;
      }

      if (state.users.some(u => u.role === 'teacher' && u.id !== userId && u.teacherName === teacherName)) {
        return showToast('Já existe um professor com este nome.', 'error');
      }

      let profileId;
      if (userId) {
        const u = state.users.find(x => x.id === userId);
        if (u) {
          const oldName = u.teacherName;
          state.students.filter(s => s.teacher === oldName).forEach(s => { s.teacher = teacherName; });
          u.name = teacherName;
          u.teacherName = teacherName;
          u.accessCode = accessCode;
        }
        showToast('Professor atualizado!');
      } else {
        profileId = 'u_prof_' + crypto.randomUUID();
        state.users.push({ id:profileId, name: teacherName, teacherName, accessCode, role: 'teacher' });
        showToast(`Professor cadastrado! Código: ${accessCode}`);
      }
      closeModal();
      const saved = await saveState();
      render();
      if (saved && profileId) openPortalPassword(profileId);
    }

    function restoreTeacherAccess(userId) {
      const teacher = state.users.find(u => u.id === userId && u.role === 'teacher');
      if (!teacher) return;
      delete teacher.disabled;
      saveState();
      render();
    }

    function deleteTeacherUser(userId) {
      if (!confirm('Revogar o acesso deste professor?')) return;
      const teacher = state.users.find(u => u.id === userId && u.role === 'teacher');
      if (!teacher) return;
      teacher.disabled = true;
      saveState();
      showToast('Acesso de professor removido.');
      render();
    }

    // =========================================================================
    // ADMIN: SCHEDULE & ATTENDANCE (WITH AUTO-GENERATION)
    // =========================================================================
    function renderAdminSchedule() {
      const activeStudents = state.students.filter(s => s.status === 'Ativo');
      const daysToShow = scheduleDayFilter === 'Todos' ? WEEKDAYS : WEEKDAYS.filter(w => String(w.id) === scheduleDayFilter);

      return `
        <div class="space-y-6 fade-in">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 class="text-2xl font-bold text-zinc-900">Agenda Semanal e Aulas do Mês</h1>
              <p class="text-sm text-zinc-500">As aulas são geradas automaticamente nos dias da semana de cada aluno.</p>
            </div>
            <div class="flex flex-wrap gap-2">
              <select onchange="scheduleDayFilter=this.value; render()" class="px-3.5 py-2 rounded-xl border border-zinc-200 text-sm bg-white">
                <option value="Todos" ${scheduleDayFilter === 'Todos' ? 'selected' : ''}>Todos os dias (Seg–Sáb)</option>
                ${WEEKDAYS.map(w => `<option value="${escapeHtml(w.id)}" ${scheduleDayFilter === String(w.id) ? 'selected' : ''}>${escapeHtml(w.full)}</option>`).join('')}
              </select>
              <button onclick="generateAllClassesForMonth(decodeURIComponent('${encodeAction(state.settings.currentMonth)}'))" class="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-brand-500/40 bg-brand-50 hover:bg-brand-100 text-brand-900 text-sm font-semibold">
                <i data-lucide="sparkles" class="w-4 h-4 text-brand-700"></i>
                <span>Gerar Aulas de ${escapeHtml(formatMonthLabel(state.settings.currentMonth).split(' ')[0])}</span>
              </button>
              ${activeStudents.length > 0 ? `
                <button onclick="openAttendanceModal(decodeURIComponent('${encodeAction(activeStudents[0].id)}'), decodeURIComponent('${encodeAction(getTodayStr())}'))" class="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold">
                  <i data-lucide="plus" class="w-4 h-4"></i>
                  <span>Lançar Aula</span>
                </button>
              ` : ''}
            </div>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            ${daysToShow.map(day => {
              const dayStudents = activeStudents
                .filter(s => (s.weekdays || []).includes(day.id))
                .sort((a, b) => a.classTime.localeCompare(b.classTime));
              return `
                <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-4 flex flex-col">
                  <div class="flex items-center justify-between pb-3 mb-3 border-b border-zinc-100">
                    <h3 class="font-bold text-zinc-900 text-sm">${escapeHtml(day.full)}</h3>
                    <span class="text-xs font-semibold px-2 py-0.5 rounded-full bg-zinc-100 text-zinc-700">${escapeHtml(dayStudents.length)} aula(s)</span>
                  </div>
                  ${dayStudents.length === 0 ? `<p class="text-xs text-zinc-400 py-6 text-center">Sem aulas agendadas</p>` : `
                    <div class="space-y-2.5">
                      ${dayStudents.map(s => {
                        const monthAtt = state.attendance.filter(a => a.studentId === s.id && a.date.startsWith(state.settings.currentMonth) && a.status === 'Presente').length;
                        return `
                          <div class="p-3 rounded-xl bg-zinc-50 border border-zinc-200/70">
                            <div class="flex items-center justify-between mb-1">
                              <span class="text-xs font-bold text-brand-700">${escapeHtml(s.classTime)} • ${escapeHtml(s.room)}</span>
                              <span class="text-[11px] font-medium text-zinc-500">${escapeHtml(monthAtt)}/${escapeHtml(s.classesPerMonth)} no mês</span>
                            </div>
                            <p class="text-sm font-semibold text-zinc-900">${escapeHtml(s.name)}</p>
                            <p class="text-xs text-zinc-500 mb-2">${escapeHtml(s.instrument)} • ${escapeHtml(s.teacher)}</p>
                            <button onclick="openAttendanceModal(decodeURIComponent('${encodeAction(s.id)}'), decodeURIComponent('${encodeAction(getTodayStr())}'))" class="w-full py-1.5 rounded-lg bg-white border border-zinc-200 hover:border-brand-500 text-xs font-semibold text-zinc-700 transition">
                              Lançar Frequência / Conteúdo
                            </button>
                          </div>
                        `;
                      }).join('')}
                    </div>
                  `}
                </div>
              `;
            }).join('')}
          </div>

          <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5">
            <h3 class="text-base font-bold text-zinc-900 mb-4">Todas as Aulas Geradas e Registradas</h3>
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-sm">
                <thead>
                  <tr class="border-b border-zinc-200 text-xs uppercase text-zinc-500">
                    <th class="py-2.5 px-3">Data</th>
                    <th class="py-2.5 px-3">Aluno</th>
                    <th class="py-2.5 px-3">Status</th>
                    <th class="py-2.5 px-3">Observação / Conteúdo</th>
                    <th class="py-2.5 px-3 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-zinc-100">
                  ${[...state.attendance].sort((a, b) => b.date.localeCompare(a.date)).map(a => {
                    const stu = state.students.find(s => s.id === a.studentId);
                    const badge = a.status === 'Presente' ? 'bg-emerald-50 text-emerald-700' : a.status === 'Falta' ? 'bg-rose-50 text-rose-700' : 'bg-brand-50 text-brand-800';
                    return `
                      <tr>
                        <td class="py-2.5 px-3 text-zinc-600">${escapeHtml(formatDateBR(a.date))} (${escapeHtml(a.time)})</td>
                        <td class="py-2.5 px-3 font-medium text-zinc-900">${stu ? escapeHtml(stu.name) : 'Aluno'}</td>
                        <td class="py-2.5 px-3"><span class="px-2 py-0.5 rounded-full text-xs font-semibold ${escapeHtml(badge)}">${escapeHtml(a.status)}</span></td>
                        <td class="py-2.5 px-3 text-zinc-500">${escapeHtml(a.note || '—')}</td>
                        <td class="py-2.5 px-3 text-right">
                          <div class="inline-flex items-center gap-1">
                            <button onclick="openEditAttendanceModal(decodeURIComponent('${encodeAction(a.id)}'))" title="Editar" class="p-1.5 rounded-lg text-zinc-500 hover:text-zinc-900 hover:bg-zinc-100"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
                            <button onclick="deleteAttendance(decodeURIComponent('${encodeAction(a.id)}'))" title="Excluir" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600 hover:bg-rose-50"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      `;
    }

    function openAttendanceModal(studentId, defaultDate) {
      if (currentUser.id !== signedUser.id) return showToast('Prévia somente para consulta.', 'info');
      const stu = state.students.find(s => s.id === studentId);
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">Registrar Aula / Frequência</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveAttendance(event)" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Aluno</label>
              <select id="att-student" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                ${state.students.filter(s => currentUser.role !== 'teacher' || s.teacher === currentUser.teacherName).map(s => `<option value="${escapeHtml(s.id)}" ${stu && stu.id === s.id ? 'selected' : ''}>${escapeHtml(s.name)} (${escapeHtml(s.instrument)})</option>`).join('')}
              </select>
            </div>
            <div class="grid grid-cols-3 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Data</label>
                <input id="att-date" type="date" required value="${escapeHtml(defaultDate)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Horário</label>
                <input id="att-time" type="time" required value="${stu ? escapeHtml(stu.classTime) : '15:00'}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Situação</label>
                <select id="att-status" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  <option value="Presente">Presente</option>
                  <option value="Falta">Falta</option>
                  <option value="Reposição">Reposição</option>
                  <option value="Agendada">Agendada</option>
                </select>
              </div>
            </div>
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Conteúdo trabalhado / Observação</label>
              <textarea id="att-note" rows="3" placeholder="Ex: Prática de escalas e música nova..." class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm"></textarea>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function saveAttendance(e) {
      e.preventDefault();
      const studentId = document.getElementById('att-student').value;
      const date = document.getElementById('att-date').value;
      const time = document.getElementById('att-time').value;
      const data = {studentId,date,time,status:document.getElementById('att-status').value,note:document.getElementById('att-note').value.trim()};
      const existing = state.attendance.find(a => a.studentId === studentId && a.date === date && a.time === time);
      if (existing) Object.assign(existing,data);
      else state.attendance.push({id: 'att_' + crypto.randomUUID(), ...data});
      saveState();
      closeModal();
      showToast('Frequência registrada!');
      render();
    }

    function openEditAttendanceModal(attId) {
      const att = state.attendance.find(a => a.id === attId);
      if (!att) return;
      const stu = state.students.find(s => s.id === att.studentId);
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <div>
              <h3 class="text-lg font-bold text-zinc-900">Editar Aula / Frequência</h3>
              <p class="text-xs text-zinc-500">${stu ? escapeHtml(stu.name) : ''}</p>
            </div>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="updateAttendance(event, decodeURIComponent('${encodeAction(attId)}'))" class="space-y-4">
            <div class="grid grid-cols-3 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Data</label>
                <input id="eatt-date" type="date" required value="${escapeHtml(att.date)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Horário</label>
                <input id="eatt-time" type="time" required value="${escapeHtml(att.time)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Situação</label>
                <select id="eatt-status" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  ${['Presente', 'Falta', 'Reposição', 'Agendada'].map(st => `<option value="${escapeHtml(st)}" ${att.status === st ? 'selected' : ''}>${escapeHtml(st)}</option>`).join('')}
                </select>
              </div>
            </div>
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Observação / Conteúdo</label>
              <textarea id="eatt-note" rows="3" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm">${escapeHtml(att.note || '')}</textarea>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function updateAttendance(e, attId) {
      e.preventDefault();
      const att = state.attendance.find(a => a.id === attId);
      if (att) {
        att.date = document.getElementById('eatt-date').value;
        att.time = document.getElementById('eatt-time').value;
        att.status = document.getElementById('eatt-status').value;
        att.note = document.getElementById('eatt-note').value.trim();
        saveState();
        showToast('Registro atualizado!');
      }
      closeModal();
      render();
    }

    function deleteAttendance(attId) {
      if (!confirm('Excluir este registro de aula?')) return;
      state.attendance = state.attendance.filter(a => a.id !== attId);
      saveState();
      showToast('Registro removido.');
      render();
    }

    // =========================================================================
    // ADMIN: COMPLETE FINANCE (TUITION + FIXED EXPENSES + ACCOUNTS/BALANCES)
    // =========================================================================
    function renderAdminFinance() {
      const totalBalance = state.accounts.reduce((s, a) => s + Number(a.balance || 0), 0);
      const months = Array.from(new Set([...state.payments.map(p => p.month), ...state.expenses.map(e => e.month), state.settings.currentMonth])).sort().reverse();
      if (!months.includes(financeMonthFilter)) financeMonthFilter = months[0];

      const monthPayments = state.payments.filter(p => p.month === financeMonthFilter);
      const paidIn = monthPayments.filter(p => p.status === 'Pago').reduce((s, p) => s + p.amount, 0);
      const monthExpenses = state.expenses.filter(e => e.month === financeMonthFilter);
      const paidOut = monthExpenses.filter(e => e.status === 'Pago').reduce((s, e) => s + e.amount, 0);

      let subContent = '';
      if (financeSubTab === 'receitas') {
        const filtered = monthPayments.filter(p => financeStatusFilter === 'Todos' || paymentStatus(p) === financeStatusFilter);
        subContent = `
          <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <div class="flex flex-wrap gap-3">
              <select onchange="financeMonthFilter=this.value; render()" class="px-3.5 py-2 rounded-xl border border-zinc-200 text-sm bg-white font-medium">
                ${months.map(m => `<option value="${escapeHtml(m)}" ${m === financeMonthFilter ? 'selected' : ''}>${escapeHtml(formatMonthLabel(m))}</option>`).join('')}
              </select>
              <select onchange="financeStatusFilter=this.value; render()" class="px-3.5 py-2 rounded-xl border border-zinc-200 text-sm bg-white">
                <option value="Todos" ${financeStatusFilter === 'Todos' ? 'selected' : ''}>Todos os Status</option>
                <option value="Pago" ${financeStatusFilter === 'Pago' ? 'selected' : ''}>Pagos</option>
                <option value="Pendente" ${financeStatusFilter === 'Pendente' ? 'selected' : ''}>Pendentes</option>
                <option value="Atrasado" ${financeStatusFilter === 'Atrasado' ? 'selected' : ''}>Atrasados</option>
              </select>
            </div>
            <div class="flex flex-wrap gap-2">
              <button onclick="openNewInvoiceModal()" class="px-3.5 py-2 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold">+ Fatura Avulsa</button>
              <button onclick="generateNextMonthInvoices()" class="px-3.5 py-2 rounded-xl bg-zinc-950 text-brand-400 text-xs font-semibold">Gerar Próximo Mês</button>
            </div>
          </div>
          <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-sm">
                <thead>
                  <tr class="bg-zinc-50 border-b border-zinc-200 text-xs font-semibold uppercase text-zinc-500">
                    <th class="py-3 px-4">Aluno</th>
                    <th class="py-3 px-4">Vencimento</th>
                    <th class="py-3 px-4">Valor</th>
                    <th class="py-3 px-4">Status</th>
                    <th class="py-3 px-4">Conta / Forma</th>
                    <th class="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-zinc-100">
                  ${filtered.map(p => {
                    const stu = state.students.find(s => s.id === p.studentId);
                    if (!stu) return '';
                    return `
                      <tr class="hover:bg-zinc-50/70">
                        <td class="py-3 px-4"><div class="font-semibold text-zinc-900">${escapeHtml(stu.name)}</div><div class="text-xs text-zinc-500">${escapeHtml(stu.instrument)}</div></td>
                        <td class="py-3 px-4 text-zinc-600">${escapeHtml(formatDateBR(p.dueDate))}</td>
                        <td class="py-3 px-4 font-semibold text-zinc-900">${escapeHtml(formatCurrency(p.amount))}</td>
                        <td class="py-3 px-4">${getPaymentBadge(paymentStatus(p))}</td>
                        <td class="py-3 px-4 text-xs text-zinc-500">${p.status === 'Pago' ? escapeHtml(`${getAccountName(p.accountId)} • ${p.method}`) : '—'}</td>
                        <td class="py-3 px-4 text-right">
                          <div class="inline-flex items-center gap-1">
                            ${p.status !== 'Pago' ? `<button onclick="openMarkPaidModal(decodeURIComponent('${encodeAction(p.id)}'))" class="px-2.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold">Dar Baixa</button>` : `<button onclick="openReceiptModal(decodeURIComponent('${encodeAction(p.id)}'))" class="px-2 py-1 rounded-lg border border-zinc-200 text-xs">Recibo</button><button onclick="revertPayment(decodeURIComponent('${encodeAction(p.id)}'))" class="px-2 py-1 rounded-lg border border-zinc-200 text-xs text-amber-700">Estornar</button>`}
                            <button onclick="openEditPaymentModal(decodeURIComponent('${encodeAction(p.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
                            <button onclick="deletePayment(decodeURIComponent('${encodeAction(p.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
                          </div>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      } else if (financeSubTab === 'despesas') {
        subContent = `
          <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm flex flex-wrap items-center justify-between gap-3">
            <select onchange="financeMonthFilter=this.value; render()" class="px-3.5 py-2 rounded-xl border border-zinc-200 text-sm bg-white font-medium">
              ${months.map(m => `<option value="${escapeHtml(m)}" ${m === financeMonthFilter ? 'selected' : ''}>${escapeHtml(formatMonthLabel(m))}</option>`).join('')}
            </select>
            <div class="flex flex-wrap gap-2">
              <button onclick="replicateFixedExpenses()" class="px-3.5 py-2 rounded-xl border border-zinc-300 bg-white hover:bg-zinc-50 text-xs font-semibold">Repetir Fixas p/ Próx. Mês</button>
              <button onclick="openExpenseModal()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-xs font-semibold">+ Nova Despesa</button>
            </div>
          </div>
          <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm overflow-hidden">
            <div class="overflow-x-auto">
              <table class="w-full text-left border-collapse text-sm">
                <thead>
                  <tr class="bg-zinc-50 border-b border-zinc-200 text-xs font-semibold uppercase text-zinc-500">
                    <th class="py-3 px-4">Despesa</th>
                    <th class="py-3 px-4">Tipo</th>
                    <th class="py-3 px-4">Vencimento</th>
                    <th class="py-3 px-4">Valor</th>
                    <th class="py-3 px-4">Status / Conta</th>
                    <th class="py-3 px-4 text-right">Ações</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-zinc-100">
                  ${monthExpenses.length === 0 ? `<tr><td colspan="6" class="py-8 text-center text-zinc-500">Nenhuma despesa cadastrada neste mês.</td></tr>` : monthExpenses.map(e => `
                    <tr class="hover:bg-zinc-50/70">
                      <td class="py-3 px-4"><div class="font-semibold text-zinc-900">${escapeHtml(e.title)}</div><div class="text-xs text-zinc-500">${escapeHtml(e.category)}</div></td>
                      <td class="py-3 px-4">${e.isFixed ? '<span class="px-2 py-0.5 rounded-full text-xs font-semibold bg-brand-50 text-brand-800">Fixa Mensal</span>' : '<span class="px-2 py-0.5 rounded-full text-xs bg-zinc-100 text-zinc-600">Avulsa</span>'}</td>
                      <td class="py-3 px-4 text-zinc-600">${escapeHtml(formatDateBR(e.dueDate))}</td>
                      <td class="py-3 px-4 font-semibold text-rose-600">-${escapeHtml(formatCurrency(e.amount))}</td>
                      <td class="py-3 px-4">
                        ${e.status === 'Pago' ? `<span class="text-xs font-semibold text-emerald-700">Pago (${escapeHtml(getAccountName(e.accountId))})</span>` : `<span class="text-xs font-semibold text-amber-600">Pendente</span>`}
                      </td>
                      <td class="py-3 px-4 text-right">
                        <div class="inline-flex items-center gap-1">
                          ${e.status !== 'Pago' ? `<button onclick="openPayExpenseModal(decodeURIComponent('${encodeAction(e.id)}'))" class="px-2.5 py-1 rounded-lg bg-zinc-950 text-brand-400 text-xs font-semibold">Pagar</button>` : `<button onclick="revertExpense(decodeURIComponent('${encodeAction(e.id)}'))" class="px-2 py-1 rounded-lg border text-xs text-amber-700">Estornar</button>`}
                          <button onclick="openExpenseModal(decodeURIComponent('${encodeAction(e.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="pencil" class="w-3.5 h-3.5"></i></button>
                          <button onclick="deleteExpense(decodeURIComponent('${encodeAction(e.id)}'))" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        `;
      } else {
        subContent = `
          <div class="flex justify-end">
            <button onclick="openAccountModal()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">+ Criar Nova Conta / Caixa</button>
          </div>
          <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            ${state.accounts.map(a => `
              <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5 flex flex-col justify-between">
                <div>
                  <div class="flex items-center justify-between mb-2">
                    <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-zinc-100 text-zinc-700">${escapeHtml(a.type)}</span>
                    <div class="inline-flex gap-1">
                      <button onclick="openAccountModal(decodeURIComponent('${encodeAction(a.id)}'))" title="Renomear ou ajustar saldo" class="p-1.5 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                      <button onclick="deleteAccount(decodeURIComponent('${encodeAction(a.id)}'))" title="Excluir conta" class="p-1.5 rounded-lg text-zinc-500 hover:text-rose-600"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
                    </div>
                  </div>
                  <h3 class="text-base font-bold text-zinc-900">${escapeHtml(a.name)}</h3>
                  <p class="text-2xl font-bold mt-2 ${a.balance >= 0 ? 'text-emerald-600' : 'text-rose-600'}">${escapeHtml(formatCurrency(a.balance))}</p>
                </div>
              </div>
            `).join('')}
          </div>
        `;
      }

      return `
        <div class="space-y-6 fade-in">
          <div>
            <h1 class="text-2xl font-bold text-zinc-900">Financeiro Completo</h1>
            <p class="text-sm text-zinc-500">Controle mensalidades, despesas fixas mensais e o saldo de cada conta ou dinheiro físico.</p>
          </div>

          <div class="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm">
              <p class="text-xs font-semibold text-zinc-400 uppercase">Saldo Total (Contas)</p>
              <p class="text-2xl font-bold text-zinc-900 mt-1">${escapeHtml(formatCurrency(totalBalance))}</p>
            </div>
            <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm">
              <p class="text-xs font-semibold text-zinc-400 uppercase">Receitas pagas por competência</p>
              <p class="text-2xl font-bold text-emerald-600 mt-1">${escapeHtml(formatCurrency(paidIn))}</p>
            </div>
            <div class="bg-white p-4 rounded-2xl border border-zinc-200 shadow-sm">
              <p class="text-xs font-semibold text-zinc-400 uppercase">Despesas pagas por competência</p>
              <p class="text-2xl font-bold text-rose-600 mt-1">${escapeHtml(formatCurrency(paidOut))}</p>
            </div>
          </div>

          <div class="flex flex-wrap p-1 bg-zinc-200/70 rounded-xl w-fit gap-1">
            <button onclick="financeSubTab='receitas'; render()" class="px-4 py-2 rounded-lg text-xs font-semibold transition ${financeSubTab === 'receitas' ? 'bg-zinc-950 text-brand-400 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}">Mensalidades (Entradas)</button>
            <button onclick="financeSubTab='despesas'; render()" class="px-4 py-2 rounded-lg text-xs font-semibold transition ${financeSubTab === 'despesas' ? 'bg-zinc-950 text-brand-400 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}">Despesas Fixas e Saídas</button>
            <button onclick="financeSubTab='contas'; render()" class="px-4 py-2 rounded-lg text-xs font-semibold transition ${financeSubTab === 'contas' ? 'bg-zinc-950 text-brand-400 shadow-sm' : 'text-zinc-600 hover:text-zinc-900'}">Contas e Saldos</button>
          </div>

          ${subContent}
        </div>
      `;
    }

    function openAccountModal(accId = null) {
      const acc = accId ? state.accounts.find(a => a.id === accId) : null;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">${acc ? 'Editar / Renomear Conta' : 'Nova Conta / Caixa'}</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveAccountForm(event, decodeURIComponent('${encodeAction(accId || '')}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Nome da Conta</label>
              <input id="acc-name" type="text" required value="${acc ? escapeHtml(acc.name) : ''}" placeholder="Ex: Banco 2, Dinheiro Físico, Mercado Pago" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Tipo</label>
                <select id="acc-type" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  ${['Dinheiro', 'Banco', 'Carteira Digital'].map(t => `<option value="${escapeHtml(t)}" ${acc && acc.type === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join('')}
                </select>
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Saldo Atual (R$)</label>
                <input id="acc-balance" type="number" step="0.01" required value="${acc ? escapeHtml(acc.balance) : 0}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar Conta</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function saveAccountForm(e, accId) {
      e.preventDefault();
      const name = document.getElementById('acc-name').value.trim();
      const type = document.getElementById('acc-type').value;
      const balance = parseFloat(document.getElementById('acc-balance').value) || 0;
      if (accId) {
        const acc = state.accounts.find(a => a.id === accId);
        if (acc) Object.assign(acc, { name, type, balance });
        showToast('Conta atualizada!');
      } else {
        state.accounts.push({ id: 'acc_' + crypto.randomUUID(), name, type, balance });
        showToast('Nova conta criada!');
      }
      saveState();
      closeModal();
      render();
    }

    function deleteAccount(accId) {
      if ([...state.payments,...state.expenses].some(p => p.accountId === accId)) return showToast('Esta conta tem lançamentos vinculados.', 'error');
      if (state.accounts.length <= 1) {
        showToast('Mantenha pelo menos 1 conta ativa.', 'error');
        return;
      }
      state.accounts = state.accounts.filter(a => a.id !== accId);
      saveState();
      showToast('Conta removida.');
      render();
    }

    function openExpenseModal(expId = null) {
      const exp = expId ? state.expenses.find(x => x.id === expId) : null;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">${exp ? 'Editar Despesa' : 'Nova Despesa'}</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveExpenseForm(event, decodeURIComponent('${encodeAction(expId || '')}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Descrição *</label>
              <input id="exp-title" type="text" required value="${exp ? escapeHtml(exp.title) : ''}" placeholder="Ex: Aluguel, Internet, Pagamento Professor" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Categoria</label>
                <input id="exp-cat" type="text" value="${exp ? escapeHtml(exp.category) : 'Estrutura'}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Valor (R$)</label>
                <input id="exp-amount" type="number" min="0" step="0.01" required value="${exp ? escapeHtml(exp.amount) : 150}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Mês Referência</label>
                <input id="exp-month" type="month" required value="${exp ? escapeHtml(exp.month) : escapeHtml(financeMonthFilter)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Vencimento</label>
                <input id="exp-due" type="date" required value="${exp ? escapeHtml(exp.dueDate) : escapeHtml(getTodayStr())}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
              </div>
            </div>
            <label class="flex items-center gap-2 text-sm text-zinc-700 cursor-pointer">
              <input id="exp-fixed" type="checkbox" ${!exp || exp.isFixed ? 'checked' : ''} class="rounded" />
              <span>Despesa Fixa Mensal (pode ser repetida todo mês)</span>
            </label>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar Despesa</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function saveExpenseForm(e, expId) {
      e.preventDefault();
      const data = {
        title: document.getElementById('exp-title').value.trim(),
        category: document.getElementById('exp-cat').value.trim() || 'Geral',
        amount: parseFloat(document.getElementById('exp-amount').value) || 0,
        month: document.getElementById('exp-month').value,
        dueDate: document.getElementById('exp-due').value,
        isFixed: document.getElementById('exp-fixed').checked
      };
      if (expId) {
        const exp = state.expenses.find(x => x.id === expId);
        if (exp?.status === 'Pago' && exp.amount !== data.amount) return showToast('Estorne a despesa antes de mudar o valor.', 'error');
        if (exp) Object.assign(exp, data);
        showToast('Despesa atualizada!');
      } else {
        state.expenses.push({ id: 'exp_' + crypto.randomUUID(), ...data, status: 'Pendente', paidAt: null, accountId: null });
        showToast('Despesa cadastrada!');
      }
      financeMonthFilter = data.month;
      saveState();
      closeModal();
      render();
    }

    function openPayExpenseModal(expId) {
      const exp = state.expenses.find(x => x.id === expId);
      if (!exp) return;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">Pagar Despesa</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <p class="text-sm text-zinc-600 mb-4"><strong>${escapeHtml(exp.title)}</strong> • Valor: <strong class="text-rose-600">${escapeHtml(formatCurrency(exp.amount))}</strong></p>
          <form onsubmit="confirmPayExpense(event, decodeURIComponent('${encodeAction(expId)}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Saiu de qual conta?</label>
              <select id="pexp-acc" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                ${state.accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)} (${escapeHtml(formatCurrency(a.balance))})</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Data do Pagamento</label>
              <input id="pexp-date" type="date" required value="${escapeHtml(getTodayStr())}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Confirmar Pagamento</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function confirmPayExpense(e, expId) {
      e.preventDefault();
      const exp = state.expenses.find(x => x.id === expId);
      const accId = document.getElementById('pexp-acc').value;
      const acc = state.accounts.find(a => a.id === accId);
      if (!acc) return showToast('Cadastre e selecione uma conta.', 'error');
      if (exp && exp.status !== 'Pago') {
        exp.status = 'Pago';
        exp.paidAt = document.getElementById('pexp-date').value;
        exp.accountId = accId;
        saveState();
        showToast('Despesa paga e descontada do saldo!');
      }
      closeModal();
      render();
    }

    function revertExpense(expId) {
      const exp = state.expenses.find(x => x.id === expId);
      if (exp?.status !== 'Pago' || !confirm('Estornar este pagamento?')) return;
      Object.assign(exp,{status:'Pendente',paidAt:null,accountId:null});
      saveState();
      render();
    }

    function deleteExpense(expId) {
      if (state.expenses.some(x => x.id === expId && x.status === 'Pago')) return showToast('Estorne a despesa primeiro.', 'error');
      if (!confirm('Excluir esta despesa em aberto?')) return;
      state.expenses = state.expenses.filter(x => x.id !== expId);
      saveState();
      showToast('Despesa removida.');
      render();
    }

    function replicateFixedExpenses() {
      const targetMonth = nextMonth(financeMonthFilter);
      let count = 0;
      state.expenses.filter(e => e.isFixed && e.month === financeMonthFilter).forEach(e => {
        const seriesId = e.seriesId || e.id;
        const exists = state.expenses.some(x => x.month === targetMonth && (x.seriesId === seriesId || (!x.seriesId && x.title === e.title && x.category === e.category)));
        if (!exists) {
          const day = e.dueDate.split('-')[2] || '10';
          state.expenses.push({
            id: 'exp_' + crypto.randomUUID(),
            seriesId, title: e.title, category: e.category, month: targetMonth, amount: e.amount,
            dueDate: dueInMonth(targetMonth,day), isFixed: true, status: 'Pendente', paidAt: null, accountId: null
          });
          count++;
        }
      });
      if (count > 0) {
        financeMonthFilter = targetMonth;
        saveState();
        showToast(`${count} despesa(s) fixa(s) gerada(s) para ${formatMonthLabel(targetMonth)}!`);
        render();
      } else {
        showToast('Nenhuma despesa fixa nova para gerar.', 'info');
      }
    }

    function openNewInvoiceModal() {
      if (state.students.length === 0) return;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">Nova Fatura / Cobrança</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveNewInvoice(event)" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Aluno</label>
              <select id="ni-student" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                ${state.students.map(s => `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)} (${escapeHtml(formatCurrency(s.monthlyFee))})</option>`).join('')}
              </select>
            </div>
            <div class="grid grid-cols-3 gap-3">
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Mês</label><input id="ni-month" type="month" required value="${escapeHtml(financeMonthFilter)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Valor (R$)</label><input id="ni-amount" type="number" min="0" step="10" required value="280" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Vencimento</label><input id="ni-due" type="date" required value="${escapeHtml(getTodayStr())}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Criar Fatura</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function saveNewInvoice(e) {
      e.preventDefault();
      const month = document.getElementById('ni-month').value;
      const dueDate = document.getElementById('ni-due').value;
      state.payments.push({
        type: 'extra', id: 'pay_' + crypto.randomUUID(), studentId: document.getElementById('ni-student').value,
        month, amount: parseFloat(document.getElementById('ni-amount').value) || 0, dueDate,
        status: dueDate < getTodayStr() ? 'Atrasado' : 'Pendente', paidAt: null, method: null, accountId: null
      });
      financeMonthFilter = month;
      saveState();
      closeModal();
      showToast('Fatura criada!');
      render();
    }

    function openEditPaymentModal(paymentId) {
      const pay = state.payments.find(p => p.id === paymentId);
      if (!pay) return;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">Editar Fatura</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="updatePayment(event, decodeURIComponent('${encodeAction(paymentId)}'))" class="space-y-4">
            <div class="grid grid-cols-2 gap-3">
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Valor (R$)</label><input id="ep-amount" type="number" min="0" step="10" required value="${escapeHtml(pay.amount)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Vencimento</label><input id="ep-due" type="date" required value="${escapeHtml(pay.dueDate)}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Salvar</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function updatePayment(e, paymentId) {
      e.preventDefault();
      const pay = state.payments.find(p => p.id === paymentId);
      if (pay?.status === 'Pago' && confirm('Estornar este recebimento?')) {
        if (pay.status === 'Pago') return showToast('Estorne a mensalidade antes de editar.', 'error');
        pay.amount = parseFloat(document.getElementById('ep-amount').value) || 0;
        pay.dueDate = document.getElementById('ep-due').value;
        saveState();
        showToast('Fatura atualizada!');
      }
      closeModal();
      render();
    }

    function deletePayment(paymentId) {
      if (state.payments.some(p => p.id === paymentId && p.status === 'Pago')) return showToast('Estorne a mensalidade primeiro.', 'error');
      if (!confirm('Excluir esta fatura em aberto?')) return;
      state.payments = state.payments.filter(p => p.id !== paymentId);
      saveState();
      showToast('Fatura removida.');
      render();
    }

    function openMarkPaidModal(paymentId) {
      const pay = state.payments.find(p => p.id === paymentId);
      const stu = pay ? state.students.find(s => s.id === pay.studentId) : null;
      if (!pay || !stu) return;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">Confirmar Recebimento</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <p class="text-sm text-zinc-600 mb-4">Aluno: <strong>${escapeHtml(stu.name)}</strong> • Valor: <strong>${escapeHtml(formatCurrency(pay.amount))}</strong></p>
          <form onsubmit="confirmPayment(event, decodeURIComponent('${encodeAction(paymentId)}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Entrou em qual conta?</label>
              <select id="pay-acc" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                ${state.accounts.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)} (${escapeHtml(formatCurrency(a.balance))})</option>`).join('')}
              </select>
            </div>
            <div class="grid grid-cols-2 gap-3">
              <div><label class="block text-xs font-semibold text-zinc-700 mb-1">Data</label><input id="pay-date" type="date" required value="${escapeHtml(getTodayStr())}" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
              <div>
                <label class="block text-xs font-semibold text-zinc-700 mb-1">Forma</label>
                <select id="pay-method" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                  <option value="Pix">Pix</option><option value="Dinheiro">Dinheiro</option><option value="Cartão de Crédito">Cartão de Crédito</option><option value="Cartão de Débito">Cartão de Débito</option>
                </select>
              </div>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-emerald-600 text-white text-sm font-semibold">Confirmar</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function confirmPayment(e, paymentId) {
      e.preventDefault();
      const pay = state.payments.find(p => p.id === paymentId);
      const accId = document.getElementById('pay-acc').value;
      const acc = state.accounts.find(a => a.id === accId);
      if (!acc) return showToast('Cadastre e selecione uma conta.', 'error');
      if (pay && pay.status !== 'Pago') {
        pay.status = 'Pago';
        pay.paidAt = document.getElementById('pay-date').value;
        pay.method = document.getElementById('pay-method').value;
        pay.accountId = accId;
        saveState();
        showToast('Pagamento confirmado e somado ao saldo da conta!');
      }
      closeModal();
      render();
    }

    function revertPayment(paymentId) {
      const pay = state.payments.find(p => p.id === paymentId);
      if (pay?.status === 'Pago' && confirm('Estornar este recebimento?')) {
        pay.status = pay.dueDate < getTodayStr() ? 'Atrasado' : 'Pendente';
        pay.paidAt = null;
        pay.method = null;
        pay.accountId = null;
        saveState();

        render();
      }
    }

    function generateNextMonthInvoices() {
      const targetMonth = nextMonth(financeMonthFilter);
      let created = 0;
      state.students.filter(s => s.status === 'Ativo' && s.monthlyFee > 0).forEach(s => {
        if (!state.payments.some(p => p.studentId === s.id && p.month === targetMonth && p.type !== 'extra')) {
          state.payments.push({
            id: 'pay_' + crypto.randomUUID(),
            type: 'regular', studentId: s.id, month: targetMonth, amount: s.monthlyFee,
            dueDate: dueInMonth(targetMonth,s.dueDay),
            status: 'Pendente', paidAt: null, method: null, accountId: null
          });
          created++;
        }
      });
      if (created > 0) {
        financeMonthFilter = targetMonth;
        saveState();
        showToast(`${created} fatura(s) gerada(s) para ${formatMonthLabel(targetMonth)}!`);
        render();
      } else {
        showToast(`Mensalidades de ${formatMonthLabel(targetMonth)} já geradas.`, 'info');
      }
    }

    function openReceiptModal(paymentId) {
      const pay = state.payments.find(p => p.id === paymentId);
      const stu = pay ? state.students.find(s => s.id === pay.studentId) : null;
      if (!pay || !stu) return;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-5">
            <h3 class="text-lg font-bold text-zinc-900">Comprovante de Mensalidade</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <div class="p-5 rounded-2xl bg-zinc-50 border border-zinc-200 space-y-2.5 text-sm">
            <div class="flex justify-between"><span class="text-zinc-500">Escola:</span><span class="font-bold">${escapeHtml(state.settings.schoolName)}</span></div>
            <div class="flex justify-between"><span class="text-zinc-500">Aluno:</span><span class="font-semibold">${escapeHtml(stu.name)} (${escapeHtml(stu.accessCode)})</span></div>
            <div class="flex justify-between"><span class="text-zinc-500">Referência:</span><span>${escapeHtml(formatMonthLabel(pay.month))}</span></div>
            <div class="flex justify-between"><span class="text-zinc-500">Data:</span><span>${escapeHtml(formatDateBR(pay.paidAt))}</span></div>
            <div class="flex justify-between"><span class="text-zinc-500">Forma:</span><span>${escapeHtml(pay.method)}</span></div>
            <div class="pt-3 border-t border-zinc-200 flex justify-between items-center"><span class="font-bold">Valor Pago:</span><span class="text-lg font-bold text-emerald-600">${escapeHtml(formatCurrency(pay.amount))}</span></div>
          </div>
          <div class="flex justify-end mt-5"><button onclick="closeModal()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Fechar</button></div>
        </div>
      `, 'max-w-md');
    }

    // =========================================================================
    // ADMIN: NOTICES (INDIVIDUAL & GENERAL)
    // =========================================================================
    function renderAdminNotices() {
      return `
        <div class="space-y-6 fade-in max-w-4xl">
          <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
            <div>
              <h1 class="text-2xl font-bold text-zinc-900">Painel de Avisos</h1>
              <p class="text-sm text-zinc-500">Envie comunicados para todos os alunos ou um aviso individual para um aluno específico.</p>
            </div>
            <button onclick="openNoticeModal()" class="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold shadow-sm">
              <i data-lucide="plus" class="w-4 h-4"></i>
              <span>Novo Aviso</span>
            </button>
          </div>

          <div class="space-y-3">
            ${state.notices.length === 0 ? `<p class="text-sm text-zinc-500 bg-white p-8 rounded-2xl border border-zinc-200 text-center">Nenhum aviso publicado ainda.</p>` : [...state.notices].reverse().map(n => {
              const isAll = n.target === 'all';
              const targetStu = !isAll ? state.students.find(s => s.id === n.target) : null;
              return `
                <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5 flex items-start justify-between gap-4">
                  <div>
                    <div class="flex flex-wrap items-center gap-2 mb-1.5">
                      <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold ${isAll ? 'bg-zinc-950 text-brand-400' : 'bg-brand-50 text-brand-800 border border-brand-200'}">
                        ${isAll ? 'Para Todos' : escapeHtml(`Individual: ${targetStu ? targetStu.name : 'Aluno'}`)}
                      </span>
                      <span class="text-xs text-zinc-400">${escapeHtml(formatDateBR(n.createdAt))}</span>
                    </div>
                    <h3 class="text-base font-bold text-zinc-900">${escapeHtml(n.title)}</h3>
                    <p class="text-sm text-zinc-600 mt-1">${escapeHtml(n.message)}</p>
                  </div>
                  <div class="inline-flex gap-1 shrink-0">
                    <button onclick="openNoticeModal(decodeURIComponent('${encodeAction(n.id)}'))" class="p-2 rounded-lg text-zinc-500 hover:bg-zinc-100"><i data-lucide="pencil" class="w-4 h-4"></i></button>
                    <button onclick="deleteNotice(decodeURIComponent('${encodeAction(n.id)}'))" class="p-2 rounded-lg text-zinc-500 hover:text-rose-600 hover:bg-rose-50"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        </div>
      `;
    }

    function openNoticeModal(noticeId = null) {
      const n = noticeId ? state.notices.find(x => x.id === noticeId) : null;
      openModal(`
        <div class="p-6">
          <div class="flex items-center justify-between pb-3 border-b border-zinc-100 mb-4">
            <h3 class="text-lg font-bold text-zinc-900">${n ? 'Editar Aviso' : 'Publicar Novo Aviso'}</h3>
            <button onclick="closeModal()" class="p-1.5 rounded-lg text-zinc-400 hover:bg-zinc-100"><i data-lucide="x" class="w-5 h-5"></i></button>
          </div>
          <form onsubmit="saveNoticeForm(event, decodeURIComponent('${encodeAction(noticeId || '')}'))" class="space-y-4">
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Destinatário</label>
              <select id="not-target" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm bg-white">
                <option value="all" ${!n || n.target === 'all' ? 'selected' : ''}>Todos os Alunos e Professores</option>
                ${state.students.map(s => `<option value="${escapeHtml(s.id)}" ${n && n.target === s.id ? 'selected' : ''}>Individual: ${escapeHtml(s.name)} (${escapeHtml(s.accessCode)})</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Título *</label>
              <input id="not-title" type="text" required value="${n ? escapeHtml(n.title) : ''}" placeholder="Ex: Apresentação de Fim de Ano" class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm" />
            </div>
            <div>
              <label class="block text-xs font-semibold text-zinc-700 mb-1">Mensagem *</label>
              <textarea id="not-msg" rows="3" required placeholder="Escreva o aviso..." class="w-full px-3 py-2 rounded-xl border border-zinc-300 text-sm">${n ? escapeHtml(n.message) : ''}</textarea>
            </div>
            <div class="flex justify-end gap-2 pt-2">
              <button type="button" onclick="closeModal()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm">Cancelar</button>
              <button type="submit" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Publicar Aviso</button>
            </div>
          </form>
        </div>
      `, 'max-w-md');
    }

    function saveNoticeForm(e, noticeId) {
      e.preventDefault();
      const target = document.getElementById('not-target').value;
      const title = document.getElementById('not-title').value.trim();
      const message = document.getElementById('not-msg').value.trim();
      if (noticeId) {
        const n = state.notices.find(x => x.id === noticeId);
        if (n) Object.assign(n, { target, title, message });
        showToast('Aviso atualizado!');
      } else {
        state.notices.push({ id: 'not_' + crypto.randomUUID(), target, title, message, createdAt: getTodayStr() });
        showToast('Aviso publicado!');
      }
      saveState();
      closeModal();
      render();
    }

    function deleteNotice(noticeId) {
      state.notices = state.notices.filter(x => x.id !== noticeId);
      saveState();
      showToast('Aviso removido.');
      render();
    }

    // =========================================================================
    // ADMIN: SETTINGS
    // =========================================================================
    function renderAdminSettings() {
      return `
        <div class="space-y-6 fade-in max-w-3xl">
          <div>
            <h1 class="text-2xl font-bold text-zinc-900">Configurações Gerais</h1>
            <p class="text-sm text-zinc-500">Edite dados da escola, instrumentos, professores e salas.</p>
          </div>
          <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-6 space-y-5">
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div><label class="block text-sm font-semibold text-zinc-700 mb-1">Nome da Escola</label><input id="set-school-name" type="text" value="${escapeHtml(state.settings.schoolName)}" class="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 text-sm" /></div>
              <div><label class="block text-sm font-semibold text-zinc-700 mb-1">Subtítulo / Cidade</label><input id="set-subtitle" type="text" value="${escapeHtml(state.settings.schoolSubtitle)}" class="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 text-sm" /></div>
            </div>
            <div><label class="block text-sm font-semibold text-zinc-700 mb-1">Chave Pix</label><input id="set-pix" type="text" value="${escapeHtml(state.settings.pixKey)}" class="w-full px-3.5 py-2.5 rounded-xl border border-zinc-300 text-sm" /></div>

            <button onclick="openPasswordModal()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Trocar minha senha</button>

            <div class="space-y-3 pt-2 border-t border-zinc-100">
              <p class="text-sm font-bold text-zinc-900">Listas de Cadastro (separe por vírgula)</p>
              <div><label class="block text-xs font-semibold text-zinc-600 mb-1">Instrumentos</label><input id="set-instruments" type="text" value="${escapeHtml(state.settings.instruments.join(', '))}" class="w-full px-3.5 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
              <div><label class="block text-xs font-semibold text-zinc-600 mb-1">Salas</label><input id="set-rooms" type="text" value="${escapeHtml(state.settings.rooms.join(', '))}" class="w-full px-3.5 py-2 rounded-xl border border-zinc-300 text-sm" /></div>
            </div>

            ${usingAdminAccount() ? `<div class="p-4 rounded-xl border border-brand-200 bg-brand-50/70 space-y-3">
              <p class="text-sm font-bold text-zinc-900">Backup para restauração</p>
              <p class="text-xs text-zinc-600">Guarda dados, configurações e códigos de acesso. Guarde o arquivo em um local privado.</p>
              <div class="flex flex-wrap gap-2">
                <button onclick="downloadJsonBackup()" class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 text-sm font-semibold">Baixar backup (.json)</button>
                <button onclick="openBackupRestore()" class="px-4 py-2 rounded-xl border border-zinc-300 text-sm font-semibold">Restaurar em projeto vazio</button>
              </div>
            </div>` : ''}

            <div class="p-4 rounded-xl bg-brand-50/70 border border-brand-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p class="text-sm font-bold text-zinc-900">Exportar dados (Excel)</p>
                <p class="text-xs text-zinc-600">Baixe uma planilha com todos os alunos, mensalidades, despesas, contas, aulas e avisos.</p>
              </div>
              <button type="button" onclick="exportExcelBackup()" class="shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-sm transition">
                <i data-lucide="file-spreadsheet" class="w-4 h-4"></i>
                <span>Baixar planilha (Excel)</span>
              </button>
            </div>

            <div class="flex justify-end pt-3 border-t border-zinc-100">
              <button onclick="saveSettings()" class="px-5 py-2.5 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-sm font-semibold">Salvar Configurações</button>
            </div>
          </div>
        </div>
      `;
    }

    const backupFormat = 'cassimiro-school-backup';
    const backupReminderMemory = new Map();
    let pendingBackupRestore = null;

    function usingAdminAccount() {
      return signedUser?.role === 'admin' && currentUser?.id === signedUser.id;
    }

    function backupWeek(date) {
      const monday = new Date(date + 'T12:00:00Z');
      monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
      return monday.toISOString().slice(0,10);
    }

    function backupPeriod(kind) {
      const today = getTodayStr();
      return kind === 'excel' ? backupWeek(today) : today;
    }

    function backupReminderKey(kind) {
      return 'cassimiro.backup.' + signedUser.id + '.' + kind;
    }

    function reminderDue(kind) {
      const key = backupReminderKey(kind);
      let last = backupReminderMemory.get(key);
      try { last ??= localStorage.getItem(key); } catch {}
      return last !== backupPeriod(kind);
    }

    function markBackupReminder(kind) {
      const key = backupReminderKey(kind);
      const period = backupPeriod(kind);
      backupReminderMemory.set(key,period);
      try { localStorage.setItem(key,period); } catch {}
    }

    function maybeShowBackupReminder() {
      if (!usingAdminAccount() || busy || !document.getElementById('modal-backdrop').classList.contains('hidden')) return;
      const json = reminderDue('json');
      const excel = reminderDue('excel');
      if (!json && !excel) return;
      const title = json ? 'Faça o download do backup' : 'Guarde uma cópia em Excel para conferência';
      openModal(`
        <div class="p-6 space-y-4" role="dialog" aria-modal="true" aria-labelledby="backup-reminder-title">
          <h2 id="backup-reminder-title" class="text-xl font-bold text-zinc-900">${title}</h2>
          ${json ? '<p class="text-sm text-zinc-600">Guarde a cópia de hoje em um local privado. Ela pode ser usada para restaurar os dados da escola.</p>' : ''}
          ${json ? '<button onclick="downloadJsonBackup(); closeModal()" class="block w-full rounded-xl bg-zinc-950 px-4 py-2.5 font-semibold text-brand-400">Baixar backup (.json)</button>' : ''}
          ${json && excel ? '<p class="text-sm text-zinc-600">Guarde também uma cópia em Excel para conferência nesta semana.</p>' : ''}
          ${excel ? '<button onclick="exportExcelBackup(); closeModal()" class="block w-full rounded-xl border border-zinc-300 px-4 py-2.5 font-semibold text-zinc-800">Baixar planilha (Excel)</button>' : ''}
          <button onclick="closeModal()" class="w-full rounded-xl px-4 py-2 text-sm font-semibold text-zinc-600">Agora não</button>
        </div>`, 'max-w-md');
      if (json) markBackupReminder('json');
      if (excel) markBackupReminder('excel');
    }

    function createJsonBackup() {
      const records = [...baseline].map(([key,body]) => {
        const [kind,id] = JSON.parse(key);
        return {kind,id,body};
      });
      if (!records.some(row => row.kind === 'settings')) {
        records.unshift({kind:'settings',id:'main',body:{...state.settings}});
      }
      return {format:backupFormat,version:1,exportedAt:new Date().toISOString(),records};
    }

    function downloadJsonBackup() {
      if (!usingAdminAccount() || busy) return;
      try {
        downloadBackupFile(JSON.stringify(createJsonBackup(), null, 2),'application/json',
          'Cassimiro_Backup_' + getTodayStr() + '.json');
        markBackupReminder('json');
        showToast('Backup preparado para download.');
      } catch {
        showToast('Não foi possível preparar o backup.', 'error');
      }
    }

    function downloadBackupFile(contents,type,name) {
      const url = URL.createObjectURL(new Blob([contents],{type}));
      const link = document.createElement('a');
      link.href = url;
      link.download = name;
      document.body.appendChild(link);
      try { link.click(); }
      finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url),30000);
      }
    }

    function openBackupRestore() {
      if (!usingAdminAccount() || busy) return;
      if (baseline.size) return showToast('Para preservar seus dados, restaure em um projeto vazio.', 'error');
      pendingBackupRestore = null;
      openModal(`<div class="p-6 space-y-4">
        <h2 class="text-xl font-bold">Restaurar backup</h2>
        <p class="text-sm text-zinc-600">Selecione o arquivo JSON exportado pelo portal. A restauração só funciona em um projeto vazio.</p>
        <input id="backup-restore-file" type="file" accept=".json,application/json" onchange="previewBackupRestore(event)" class="w-full text-sm" aria-label="Arquivo JSON">
        <p id="backup-restore-summary" class="text-sm text-zinc-700" role="status"></p>
        <div class="flex justify-end gap-2">
          <button onclick="closeModal()" class="px-4 py-2 rounded-xl border">Cancelar</button>
          <button id="backup-restore-confirm" onclick="restoreJsonBackup()" disabled class="px-4 py-2 rounded-xl bg-zinc-950 text-brand-400 disabled:opacity-40">Restaurar dados</button>
        </div>
      </div>`,'max-w-md');
    }

    async function previewBackupRestore(event) {
      const field = event.target;
      const file = field.files[0];
      const summary = document.getElementById('backup-restore-summary');
      const confirmButton = document.getElementById('backup-restore-confirm');
      confirmButton.disabled = true;
      pendingBackupRestore = null;
      if (!file || file.size > 5000000) {
        summary.textContent = 'Selecione um JSON de até 5 MB.';
        return;
      }
      try {
        const backup = JSON.parse(await file.text());
        if (!field.isConnected || field.files[0] !== file || !usingAdminAccount()) return;
        const date = new Date(backup.exportedAt);
        if (backup.format !== backupFormat || backup.version !== 1 || !Array.isArray(backup.records) ||
            Number.isNaN(date.getTime())) throw new Error();
        pendingBackupRestore = backup;
        const when = date.toLocaleString('pt-BR',{timeZone:'America/Sao_Paulo'});
        const students = backup.records.filter(row => row?.kind === 'students').length;
        summary.textContent = `Backup de ${when}. ${students} aluno(s), ${backup.records.length} registro(s) no total.`;
        confirmButton.disabled = false;
      } catch {
        if (field.isConnected && field.files[0] === file) summary.textContent = 'Arquivo de backup incompatível.';
      }
    }

    async function restoreJsonBackup() {
      if (!usingAdminAccount() || busy || !pendingBackupRestore || baseline.size) return;
      const backup = pendingBackupRestore;
      const epoch = sessionEpoch;
      setBusy(true);
      try {
        const {data,error} = await db.rpc('cassimiro_restore_backup',{backup});
        if (epoch !== sessionEpoch) return;
        if (error) throw error;
        readSnapshot(data);
        pendingBackupRestore = null;
        closeModal();
        showToast('Dados restaurados. Confira os cadastros e defina as senhas das contas que precisarem de um novo acesso.', 'info');
      } catch (error) {
        showToast(error.message || 'Não foi possível restaurar.', 'error');
      } finally { setBusy(false); render(); }
    }

    function escXml(v) {
      return String(v == null ? '' : v)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    }

    function buildXmlSheet(name, headers, rows) {
      const headXml = '<Row>' + headers.map(h => `<Cell><Data ss:Type="String">${escXml(h)}</Data></Cell>`).join('') + '</Row>';
      const bodyXml = rows.map(r => '<Row>' + r.map(c => {
        const isNum = typeof c === 'number' && !isNaN(c);
        return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${escXml(c)}</Data></Cell>`;
      }).join('') + '</Row>').join('');
      return `<Worksheet ss:Name="${escXml(name.slice(0, 31))}"><Table>${headXml}${bodyXml}</Table></Worksheet>`;
    }

    function exportExcelBackup() {
      if (!usingAdminAccount() || busy) return;
      const stuMap = Object.create(null);
      state.students.forEach(st => { stuMap[st.id] = st.name; });

      const sAlunos = buildXmlSheet('Alunos',
        ['Nome', 'Codigo', 'Telefone', 'Instrumento', 'Professor', 'Sala', 'Dias', 'Horario', 'Aulas/Mes', 'Mensalidade', 'Dia Venc.', 'Status'],
        state.students.map(st => [
          st.name, st.accessCode, st.phone, st.instrument, st.teacher, st.room || '',
          (st.weekdays || []).map(getWeekdayShort).join(', '), st.classTime, st.classesPerMonth,
          Number(st.monthlyFee || 0), Number(st.dueDay || 10), st.status
        ])
      );

      const sMensalidades = buildXmlSheet('Mensalidades',
        ['Aluno', 'Mes', 'Valor', 'Vencimento', 'Status', 'Data Pagamento', 'Forma', 'Conta'],
        state.payments.map(p => [
          stuMap[p.studentId] || '', p.month, Number(p.amount || 0), formatDateBR(p.dueDate),
          p.status, p.paidAt ? formatDateBR(p.paidAt) : '', p.method || '', p.accountId ? getAccountName(p.accountId) : ''
        ])
      );

      const sDespesas = buildXmlSheet('Despesas',
        ['Descricao', 'Categoria', 'Mes', 'Valor', 'Vencimento', 'Fixa Mensal', 'Status', 'Data Pagamento', 'Conta'],
        state.expenses.map(e => [
          e.title, e.category, e.month, Number(e.amount || 0), formatDateBR(e.dueDate),
          e.isFixed ? 'Sim' : 'Nao', e.status, e.paidAt ? formatDateBR(e.paidAt) : '', e.accountId ? getAccountName(e.accountId) : ''
        ])
      );

      const sContas = buildXmlSheet('Contas e Saldos',
        ['Conta', 'Tipo', 'Saldo Atual'],
        state.accounts.map(a => [a.name, a.type, Number(a.balance || 0)])
      );

      const sAulas = buildXmlSheet('Aulas e Frequencia',
        ['Data', 'Horario', 'Aluno', 'Status', 'Observacao'],
        state.attendance.map(a => [
          formatDateBR(a.date), a.time, stuMap[a.studentId] || '', a.status, a.note || ''
        ])
      );

      const sAvisos = buildXmlSheet('Avisos',
        ['Data', 'Destinatario', 'Titulo', 'Mensagem'],
        state.notices.map(n => [
          formatDateBR(n.createdAt), n.target === 'all' ? 'Todos' : (stuMap[n.target] || 'Aluno'), n.title, n.message
        ])
      );

      const xml = '<?xml version="1.0" encoding="UTF-8"?>' +
        '<?mso-application progid="Excel.Sheet"?>' +
        '<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">' +
        sAlunos + sMensalidades + sDespesas + sContas + sAulas + sAvisos +
        '</Workbook>';

      try {
        downloadBackupFile(xml, 'application/vnd.ms-excel;charset=utf-8', 'Cassimiro_Conferencia_' + getTodayStr() + '.xls');
        markBackupReminder('excel');
        showToast('Planilha preparada para download.');
      } catch (err) {
        showToast('Erro ao gerar planilha.', 'error');
      }
    }

    function saveSettings() {
      state.settings.schoolName = document.getElementById('set-school-name').value.trim() || 'Cassimiro Music & Co.';
      state.settings.schoolSubtitle = document.getElementById('set-subtitle').value.trim();
      state.settings.pixKey = document.getElementById('set-pix').value.trim();

      const parseList = (id, fallback) => {
        const arr = document.getElementById(id).value.split(',').map(x => x.trim()).filter(Boolean);
        return arr.length > 0 ? arr : fallback;
      };
      state.settings.instruments = parseList('set-instruments', state.settings.instruments);
      state.settings.rooms = parseList('set-rooms', state.settings.rooms);

      saveState();
      showToast('Configurações salvas!');
      render();
    }

    function renderSuperadminPanel() {
      return `<div class="space-y-5 max-w-3xl">
        <h1 class="text-2xl font-bold">BertoliniTools</h1>
        <p class="text-sm text-zinc-500">Acesso de suporte para consulta. Use Alunos ou Professores para abrir uma prévia do portal.</p>
        
        <button onclick="openPasswordModal()" class="px-4 py-2 rounded-xl border">Trocar minha senha</button>
      </div>`;
    }

    // =========================================================================
    // TEACHER PORTAL (MY STUDENTS & SCHEDULED DATES)
    // =========================================================================
    function renderTeacherLayout() {
      const myStudents = state.students.filter(s => s.teacher === currentUser.teacherName && s.status === 'Ativo');
      const generalNotices = state.notices.filter(n => n.target === 'all');

      return `
        <div class="min-h-screen bg-zinc-50 flex flex-col">
          <header class="bg-zinc-950 text-white border-b border-zinc-800 sticky top-0 z-20">
            <div class="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between">
              <div class="flex items-center gap-3">
                <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Logo" class="w-9 h-9 rounded-full object-cover border border-brand-500" />
                <div>
                  <span class="font-bold text-white text-sm sm:text-base block leading-tight">${escapeHtml(state.settings.schoolName)}</span>
                  <span class="text-xs text-sky-400">Portal do Professor • <span class="font-mono">${escapeHtml(currentUser.accessCode)}</span></span>
                </div>
              </div>
              <div class="flex items-center gap-2">
                <button onclick="openInstallGuideModal()" class="p-2 rounded-xl border border-zinc-700 bg-zinc-900 text-brand-400" title="Instalar App"><i data-lucide="smartphone" class="w-4 h-4"></i></button>
                <button onclick="openPasswordModal()" class="px-2 py-1 rounded-xl border border-zinc-700 text-zinc-200 text-xs" title="Trocar senha">Senha</button>
                <button onclick="logout()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-semibold text-zinc-200">
                  <i data-lucide="log-out" class="w-3.5 h-3.5"></i><span>Sair</span>
                </button>
              </div>
            </div>
          </header>

          <main class="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-6 fade-in">
            <div class="bg-gradient-to-r from-zinc-950 to-zinc-800 rounded-2xl p-6 text-white border border-brand-500/30">
              <span class="text-xs font-semibold uppercase tracking-wider text-brand-400">Área do Professor</span>
              <h1 class="text-2xl font-bold mt-1">Olá, ${escapeHtml(currentUser.teacherName)}</h1>
              <p class="text-sm text-zinc-300 mt-1">Você tem <strong>${escapeHtml(myStudents.length)} aluno(s) ativo(s)</strong>. Confira abaixo as datas agendadas de cada aluno e registre presenças.</p>
            </div>

            ${generalNotices.length > 0 ? `
              <div class="bg-brand-50 border border-brand-200 rounded-2xl p-4 space-y-2">
                <p class="text-xs font-bold uppercase tracking-wider text-brand-800 flex items-center gap-1.5"><i data-lucide="megaphone" class="w-4 h-4"></i> Avisos da Escola</p>
                ${generalNotices.map(n => `<div class="text-sm text-zinc-800"><strong>${escapeHtml(n.title)}:</strong> ${escapeHtml(n.message)}</div>`).join('')}
              </div>
            ` : ''}

            <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
              ${myStudents.length === 0 ? `<p class="text-sm text-zinc-500">Nenhum aluno vinculado a você no momento.</p>` : myStudents.map(s => {
                const nextDates = getNextClassDates(s, 4);
                const daysStr = (s.weekdays || []).map(getWeekdayShort).join(', ');
                return `
                  <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5 flex flex-col justify-between">
                    <div>
                      <div class="flex items-center justify-between mb-2">
                        <span class="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-zinc-950 text-brand-400">${escapeHtml(s.instrument)}</span>
                        <span class="text-xs text-zinc-500">${escapeHtml(daysStr)} às ${escapeHtml(s.classTime)} • ${escapeHtml(s.room)}</span>
                      </div>
                      <h3 class="text-lg font-bold text-zinc-900">${escapeHtml(s.name)}</h3>
                      <p class="text-xs font-semibold text-zinc-500 uppercase tracking-wider mt-3 mb-2">Próximas Datas Agendadas</p>
                      <div class="space-y-1.5">
                        ${nextDates.map(d => `
                          <div class="flex items-center justify-between text-xs py-1 border-b border-zinc-100 last:border-0">
                            <span class="font-medium text-zinc-800">${escapeHtml(d.weekdayName)}, ${escapeHtml(formatDateBR(d.date))}</span>
                            <span class="text-zinc-500">${escapeHtml(d.time)}</span>
                          </div>
                        `).join('')}
                      </div>
                    </div>
                    <button onclick="openAttendanceModal(decodeURIComponent('${encodeAction(s.id)}'), decodeURIComponent('${encodeAction(getTodayStr())}'))" class="mt-4 w-full py-2 rounded-xl bg-zinc-950 hover:bg-zinc-800 text-brand-400 text-xs font-semibold transition">
                      Registrar Presença / Conteúdo
                    </button>
                  </div>
                `;
              }).join('')}
            </div>
          </main>
          <footer class="py-4 px-6 text-center text-[11px] text-zinc-400 border-t border-zinc-200/70">
            Desenvolvido por <span class="font-semibold text-zinc-600">Bertolini Tools</span>
          </footer>
        </div>
      `;
    }

    // =========================================================================
    // STUDENT PORTAL (WITH INDIVIDUAL & GENERAL NOTICES + SCHEDULE)
    // =========================================================================
    function renderStudentLayout() {
      const stu = state.students.find(s => s.id === currentUser.studentId);
      if (!stu) {
        return `<div class="p-8 text-center"><p>Cadastro não encontrado.</p><button onclick="logout()" class="mt-4 px-4 py-2 bg-zinc-950 text-brand-400 rounded-xl">Voltar</button></div>`;
      }

      const curPay = state.payments.find(p => p.studentId === stu.id && p.month === state.settings.currentMonth && p.type !== 'extra');
      const nextClasses = getNextClassDates(stu, 4);
      const nextClass = nextClasses[0];
      const stuAttendance = state.attendance.filter(a => a.studentId === stu.id).sort((a, b) => b.date.localeCompare(a.date));
      const monthDone = stuAttendance.filter(a => a.date.startsWith(state.settings.currentMonth) && a.status === 'Presente').length;
      const stuPayments = state.payments.filter(p => p.studentId === stu.id).sort((a, b) => b.month.localeCompare(a.month));
      const myNotices = state.notices.filter(n => n.target === 'all' || n.target === stu.id).reverse();

      return `
        <div class="min-h-screen bg-zinc-50 flex flex-col">
          <header class="bg-zinc-950 text-white border-b border-zinc-800 sticky top-0 z-20">
            <div class="max-w-5xl mx-auto px-4 sm:px-6 py-3.5 flex items-center justify-between">
              <div class="flex items-center gap-3">
                <img src="${escapeHtml(SCHOOL_LOGO)}" alt="Logo" class="w-9 h-9 rounded-full object-cover border border-brand-500" />
                <div>
                  <span class="font-bold text-white text-sm sm:text-base block leading-tight">${escapeHtml(state.settings.schoolName)}</span>
                  <span class="text-xs text-brand-400">Portal do Aluno • <span class="font-mono">${escapeHtml(stu.accessCode)}</span></span>
                </div>
              </div>
              <div class="flex items-center gap-2">
                <button onclick="openInstallGuideModal()" class="p-2 rounded-xl border border-zinc-700 bg-zinc-900 text-brand-400" title="Instalar App"><i data-lucide="smartphone" class="w-4 h-4"></i></button>
                <button onclick="openPasswordModal()" class="px-2 py-1 rounded-xl border border-zinc-700 text-zinc-200 text-xs" title="Trocar senha">Senha</button>
                <button onclick="logout()" class="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-xs font-semibold text-zinc-200">
                  <i data-lucide="log-out" class="w-3.5 h-3.5"></i><span>Sair</span>
                </button>
              </div>
            </div>
          </header>

          <main class="flex-1 max-w-5xl w-full mx-auto p-4 sm:p-6 space-y-6 fade-in">
            <div class="bg-gradient-to-r from-zinc-950 via-zinc-900 to-zinc-800 rounded-2xl p-6 text-white shadow-md border border-brand-500/30">
              <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
                <div>
                  <span class="text-xs font-semibold uppercase tracking-wider text-brand-400">Olá, ${escapeHtml(stu.name.split(' ')[0])}! (${escapeHtml(stu.accessCode)})</span>
                  <h1 class="text-2xl font-bold mt-1">Seu resumo de ${escapeHtml(formatMonthLabel(state.settings.currentMonth))}</h1>
                  <p class="text-sm text-zinc-300 mt-1">Curso de <strong class="text-brand-300">${escapeHtml(stu.instrument)}</strong> com ${escapeHtml(stu.teacher)} (${escapeHtml(stu.daysPerWeek)}x/sem • ${escapeHtml(stu.classesPerMonth)} aulas/mês)</p>
                </div>
                <div class="bg-brand-500/15 border border-brand-500/30 rounded-xl px-4 py-3 text-center shrink-0">
                  <p class="text-xs text-brand-300">Aulas concluídas no mês</p>
                  <p class="text-2xl font-bold text-white">${escapeHtml(monthDone)} <span class="text-sm font-normal text-zinc-400">/ ${escapeHtml(stu.classesPerMonth)}</span></p>
                </div>
              </div>
            </div>

            ${myNotices.length > 0 ? `
              <div class="bg-white rounded-2xl border border-brand-300 shadow-sm p-5 space-y-3">
                <p class="text-xs font-bold uppercase tracking-wider text-brand-700 flex items-center gap-1.5">
                  <i data-lucide="megaphone" class="w-4 h-4"></i> Mural de Avisos
                </p>
                <div class="space-y-2.5">
                  ${myNotices.map(n => `
                    <div class="p-3.5 rounded-xl ${n.target === stu.id ? 'bg-brand-50 border border-brand-200' : 'bg-zinc-50 border border-zinc-200'}">
                      <div class="flex items-center justify-between gap-2 mb-1">
                        <span class="text-sm font-bold text-zinc-900">${escapeHtml(n.title)}</span>
                        <span class="text-[11px] font-semibold px-2 py-0.5 rounded-full ${n.target === stu.id ? 'bg-zinc-950 text-brand-400' : 'bg-zinc-200 text-zinc-700'}">
                          ${n.target === stu.id ? 'Para você' : 'Aviso Geral'}
                        </span>
                      </div>
                      <p class="text-xs text-zinc-700">${escapeHtml(n.message)}</p>
                    </div>
                  `).join('')}
                </div>
              </div>
            ` : ''}

            <div class="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-6 flex flex-col justify-between">
                <div>
                  <div class="flex items-center justify-between mb-4">
                    <span class="text-xs font-bold uppercase tracking-wider text-brand-700 flex items-center gap-1.5"><i data-lucide="calendar" class="w-4 h-4"></i> Próxima Aula</span>
                    ${nextClass && nextClass.isToday ? '<span class="px-2.5 py-0.5 rounded-full text-xs font-bold bg-emerald-100 text-emerald-700">É Hoje!</span>' : ''}
                  </div>
                  ${nextClass ? `
                    <div class="p-4 rounded-xl bg-brand-50/70 border border-brand-200 mb-4">
                      <p class="text-lg font-bold text-zinc-900">${escapeHtml(nextClass.weekdayName)}, ${escapeHtml(formatDateBR(nextClass.date))}</p>
                      <p class="text-sm text-zinc-700 mt-1 flex items-center gap-2"><i data-lucide="clock" class="w-4 h-4 text-brand-700"></i><span>Horário: <strong>${escapeHtml(nextClass.time)}</strong> • ${escapeHtml(nextClass.room)}</span></p>
                    </div>
                  ` : `<p class="text-sm text-zinc-500">Nenhuma aula agendada.</p>`}
                  <p class="text-xs font-semibold text-zinc-500 uppercase tracking-wider mb-2">Próximas Datas</p>
                  <div class="space-y-2">
                    ${nextClasses.slice(1).map(c => `
                      <div class="flex items-center justify-between text-sm py-1.5 border-b border-zinc-100 last:border-0">
                        <span class="text-zinc-700 font-medium">${escapeHtml(c.weekdayName)} (${escapeHtml(formatDateBR(c.date))})</span>
                        <span class="text-xs text-zinc-500">${escapeHtml(c.time)}</span>
                      </div>
                    `).join('')}
                  </div>
                </div>
              </div>

              <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-6 flex flex-col justify-between">
                <div>
                  <div class="flex items-center justify-between mb-4">
                    <span class="text-xs font-bold uppercase tracking-wider text-zinc-500 flex items-center gap-1.5"><i data-lucide="wallet" class="w-4 h-4"></i> Mensalidade do Mês</span>
                    ${curPay ? getPaymentBadge(paymentStatus(curPay)) : ''}
                  </div>
                  ${curPay ? `
                    <div class="p-4 rounded-xl ${curPay.status === 'Pago' ? 'bg-emerald-50/70 border border-emerald-200' : paymentStatus(curPay) === 'Atrasado' ? 'bg-rose-50/70 border border-rose-200' : 'bg-amber-50/70 border border-amber-200'} mb-4">
                      <p class="text-xs text-zinc-600">${escapeHtml(formatMonthLabel(curPay.month))} • Vencimento ${escapeHtml(formatDateBR(curPay.dueDate))}</p>
                      <p class="text-2xl font-bold text-zinc-900 mt-1">${escapeHtml(formatCurrency(curPay.amount))}</p>
                      ${curPay.status === 'Pago' ? `<p class="text-xs text-emerald-700 font-medium mt-2">Pago em ${escapeHtml(formatDateBR(curPay.paidAt))} via ${escapeHtml(curPay.method)}</p>` : `<p class="text-xs text-zinc-700 mt-2">Pague via Pix e envie o comprovante para a secretaria.</p>`}
                    </div>
                  ` : '<p class="text-sm text-zinc-500">Nenhuma fatura gerada para este mês.</p>'}
                </div>
                ${curPay && curPay.status !== 'Pago' ? `
                  <div class="p-3 rounded-xl bg-zinc-50 border border-zinc-200 flex items-center justify-between gap-2">
                    <div class="min-w-0"><p class="text-[11px] font-semibold text-zinc-500 uppercase">Chave Pix da Escola</p><p class="text-xs font-mono text-zinc-800 truncate">${escapeHtml(state.settings.pixKey)}</p></div>
                    <button onclick="copyText(state.settings.pixKey, 'Chave Pix copiada!')" class="shrink-0 px-3 py-1.5 rounded-lg bg-zinc-950 text-brand-400 text-xs font-semibold">Copiar Pix</button>
                  </div>
                ` : curPay ? `<button onclick="openReceiptModal(decodeURIComponent('${encodeAction(curPay.id)}'))" class="w-full py-2.5 rounded-xl border border-zinc-200 hover:bg-zinc-50 text-sm font-semibold text-zinc-700">Ver Comprovante</button>` : ''}
              </div>
            </div>

            <div class="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5">
                <h3 class="text-base font-bold text-zinc-900 mb-3">Histórico Financeiro</h3>
                <div class="space-y-2.5">
                  ${stuPayments.map(p => `
                    <div class="flex items-center justify-between p-3 rounded-xl bg-zinc-50 border border-zinc-100">
                      <div><p class="text-sm font-semibold text-zinc-900">${escapeHtml(formatMonthLabel(p.month))}</p><p class="text-xs text-zinc-500">Venc.: ${escapeHtml(formatDateBR(p.dueDate))} • ${escapeHtml(formatCurrency(p.amount))}</p></div>
                      <div class="text-right">${getPaymentBadge(paymentStatus(p))}${p.paidAt ? `<p class="text-[11px] text-zinc-400 mt-1">Em ${escapeHtml(formatDateBR(p.paidAt))}</p>` : ''}</div>
                    </div>
                  `).join('')}
                </div>
              </div>

              <div class="bg-white rounded-2xl border border-zinc-200 shadow-sm p-5">
                <h3 class="text-base font-bold text-zinc-900 mb-3">Registro de Aulas e Conteúdo</h3>
                ${stuAttendance.length === 0 ? `<p class="text-sm text-zinc-500 py-6 text-center">Nenhum registro de aula ainda.</p>` : `
                  <div class="space-y-2.5">
                    ${stuAttendance.map(a => {
                      const badge = a.status === 'Presente' ? 'bg-emerald-100 text-emerald-700' : a.status === 'Falta' ? 'bg-rose-100 text-rose-700' : 'bg-brand-100 text-brand-800';
                      return `
                        <div class="p-3 rounded-xl bg-zinc-50 border border-zinc-100">
                          <div class="flex items-center justify-between mb-1"><span class="text-xs font-bold text-zinc-700">${escapeHtml(formatDateBR(a.date))} às ${escapeHtml(a.time)}</span><span class="px-2 py-0.5 rounded-full text-[11px] font-semibold ${escapeHtml(badge)}">${escapeHtml(a.status)}</span></div>
                          <p class="text-xs text-zinc-600">${escapeHtml(a.note || 'Aula regular')}</p>
                        </div>
                      `;
                    }).join('')}
                  </div>
                `}
              </div>
            </div>
          </main>
          <footer class="py-4 px-6 text-center text-[11px] text-zinc-400 border-t border-zinc-200/70">
            Desenvolvido por <span class="font-semibold text-zinc-600">Bertolini Tools</span>
          </footer>
        </div>
      `;
    }

    // =========================================================================
    // CHARTS INITIALIZATION
    // =========================================================================
    function initDashboardCharts() {
      if (typeof Chart === 'undefined') return;
      Object.values(chartInstances).forEach(c => c.destroy());
      chartInstances = {};

      const revCanvas = document.getElementById('revenueChart');
      if (revCanvas) {
        const today = new Date(getTodayStr() + 'T12:00:00');
        const months = [2,1,0].map(offset => {
          const date = new Date(today.getFullYear(),today.getMonth() - offset,1);
          return date.getFullYear() + '-' + String(date.getMonth()+1).padStart(2,'0');
        });
        const paidTotals = entries => months.map(month => entries.filter(e => e.status === 'Pago' && e.paidAt?.startsWith(month))
          .reduce((total,e) => total + e.amount,0));

        chartInstances.rev = new Chart(revCanvas, {
          type: 'bar',
          data: {
            labels: months.map(formatMonthLabel),
            datasets: [
              { label: 'Receitas (R$)', data: paidTotals(state.payments), backgroundColor: '#18181b', borderRadius: 6 },
              { label: 'Despesas Pagas (R$)', data: paidTotals(state.expenses), backgroundColor: '#c59b27', borderRadius: 6 }
            ]
          },
          options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom' } }, scales: { y: { beginAtZero: true } } }
        });
      }

      const instCanvas = document.getElementById('instrumentsChart');
      if (instCanvas) {
        const counts = Object.create(null);
        state.students.filter(s => s.status === 'Ativo').forEach(s => { counts[s.instrument] = (counts[s.instrument] || 0) + 1; });
        chartInstances.inst = new Chart(instCanvas, {
          type: 'doughnut',
          data: {
            labels: Object.keys(counts),
            datasets: [{ data: Object.values(counts), backgroundColor: ['#18181b', '#c59b27', '#10b981', '#52525b', '#e3bb53', '#3f3f46'], borderWidth: 0 }]
          },
          options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { position: 'bottom', labels: { boxWidth: 12, font: { size: 11 } } } }, cutout: '65%' }
        });
      }
    }

    // =========================================================================
    // MAIN RENDER
    // =========================================================================
    function render() {
      const app = document.getElementById('app');
      let html = '';
      if (!currentUser) {
        html = renderAuthScreen();
      } else if (currentUser.role === 'admin' || currentUser.role === 'superadmin') {
        html = renderAdminLayout();
        if (activeTab === 'dashboard') setTimeout(initDashboardCharts, 0);
      } else if (currentUser.role === 'teacher') {
        html = renderTeacherLayout();
      } else {
        html = renderStudentLayout();
      }
      if (previewOwner && currentUser && currentUser.role !== 'superadmin') {
        html += `<div class="fixed bottom-4 left-4 z-50"><button onclick="returnToAccount()" class="px-4 py-2.5 rounded-full bg-zinc-950 text-brand-400 border border-brand-500 shadow-xl text-xs font-bold flex items-center gap-2 hover:bg-zinc-900"><i data-lucide="shield-check" class="w-4 h-4"></i><span>Sair da prévia</span></button></div>`;
      }
      app.innerHTML = html;
      if (signedUser?.role === 'superadmin') {
        const allowed = /^(activeTab=|mobileMenuOpen=|logout\(|openPasswordModal\(|openInstallGuideModal\(|impersonate|returnToAccount\(|openReceiptModal\(|copyText\()/;
        for (const button of app.querySelectorAll('button[onclick]')) {
          if (!allowed.test(button.getAttribute('onclick'))) button.hidden = true;
        }
      }
      if (window.lucide) lucide.createIcons();
    }

    window.addEventListener('DOMContentLoaded', async () => {
      setupPwaManifest();
      render();
      if (!db) return showToast('A conexão do sistema ainda precisa ser configurada.', 'error');
      db.auth.onAuthStateChange((event) => {
        if (event === 'SIGNED_OUT') {
          clearSession();
          render();
        }
      });
      setBusy(true);
      try {
        const { data, error } = await db.auth.getSession();
        if (error) throw error;
        if (data.session) await loadSession();
      } catch {
        showToast('Não foi possível restaurar a sessão. Entre novamente ou verifique a conexão.', 'error');
      } finally { setBusy(false); render(); maybeShowBackupReminder(); }
      document.addEventListener('visibilitychange', async () => {
        if (document.hidden || !signedUser || busy || !document.getElementById('modal-backdrop').classList.contains('hidden')) return;
        setBusy(true);
        try { await loadSession(); } catch { showToast('Não foi possível atualizar os dados.', 'error'); }
        finally { setBusy(false); render(); maybeShowBackupReminder(); }
      });
    });
  
