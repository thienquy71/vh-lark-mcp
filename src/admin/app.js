'use strict';
/* Dashboard /admin. Không framework, không thư viện ngoài (CSP chỉ cho 'self').
   Mọi chuỗi lấy từ log (tên, tham số, lỗi) đi vào DOM bằng textContent — tham
   số tool là nội dung người dùng gửi đi, không được phép thành HTML. */
(() => {
  const TZ = 'Asia/Ho_Chi_Minh';
  const $app = document.getElementById('app');
  const $tip = document.getElementById('tip');

  // ── DOM helpers ─────────────────────────────────────────────────────────
  function add(el, kids) {
    for (const k of kids.flat(Infinity)) {
      if (k === null || k === undefined || k === false) continue;
      el.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return el;
  }
  function attrs(el, a) {
    for (const [k, v] of Object.entries(a || {})) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') el.setAttribute('class', v);
      // CSP không có 'unsafe-inline': setAttribute('style') bị chặn, CSSOM thì không.
      else if (k === 'style') el.style.cssText = v;
      else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
      else el.setAttribute(k, v === true ? '' : String(v));
    }
    return el;
  }
  const h = (tag, a, ...kids) => add(attrs(document.createElement(tag), a), kids);
  const SVG = 'http://www.w3.org/2000/svg';
  const s = (tag, a, ...kids) => add(attrs(document.createElementNS(SVG, tag), a), kids);

  // ── Định dạng ───────────────────────────────────────────────────────────
  const nf = new Intl.NumberFormat('vi-VN');
  const int = (n) => nf.format(Math.round(Number(n) || 0));
  const pct = (a, b) => (b ? `${(Math.round((a / b) * 1000) / 10).toLocaleString('vi-VN')}%` : '—');
  const fmtDT = new Intl.DateTimeFormat('vi-VN', { timeZone: TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  const fmtDay = new Intl.DateTimeFormat('vi-VN', { timeZone: 'UTC', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric' });
  const dt = (v) => (v ? fmtDT.format(new Date(v)) : '');
  const ms = (v) => {
    if (v === null || v === undefined) return '—';
    const n = Number(v);
    return n >= 1000 ? `${(Math.round(n / 100) / 10).toLocaleString('vi-VN')} s` : `${Math.round(n)} ms`;
  };
  function ago(v) {
    if (!v) return '';
    const m = Math.round((Date.now() - new Date(v).getTime()) / 60000);
    if (m < 1) return 'vừa xong';
    if (m < 60) return `${m} phút trước`;
    if (m < 1440) return `${Math.round(m / 60)} giờ trước`;
    return `${Math.round(m / 1440)} ngày trước`;
  }
  const todayStr = () => new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date());
  const addDays = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
  const ddmm = (d) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;

  // ── Trạng thái: bộ lọc tác động lên MỌI khối bên dưới ───────────────────
  const state = { preset: '7', from: addDays(todayStr(), -6), to: todayStr(), q: '', status: '', tool: '', user: '', userName: '', canary: false, tab: 'logs', page: 1, chartTable: false };
  let me = null;

  function query(extra = {}) {
    const p = new URLSearchParams({ from: state.from, to: state.to, ...extra });
    if (state.q) p.set('q', state.q);
    if (state.status) p.set('status', state.status);
    if (state.tool) p.set('tool', state.tool);
    if (state.user) p.set('user', state.user);
    if (state.canary) p.set('canary', '1');
    return p.toString();
  }

  async function api(path, opts = {}) {
    const res = await fetch(path, { credentials: 'same-origin', ...opts });
    const data = await res.json().catch(() => ({}));
    if (res.status === 401) {
      showLogin();
      throw new Error('auth');
    }
    if (!res.ok) throw new Error(data.error || `Lỗi ${res.status}`);
    return data;
  }

  // ── Tooltip ─────────────────────────────────────────────────────────────
  function showTip(ev, title, rows) {
    $tip.replaceChildren(
      h('div', { class: 't' }, title),
      ...rows.map((r) => h('div', { class: 'row' }, h('span', { class: 'key', style: `background:${r.color}` }), h('b', null, r.value), h('span', null, r.label))),
    );
    $tip.hidden = false;
    const box = $tip.getBoundingClientRect();
    let x, y;
    if (ev && 'clientX' in ev && ev.clientX) {
      x = ev.clientX + 14;
      y = ev.clientY + 14;
    } else {
      const r = ev.target.getBoundingClientRect();
      x = r.right + 8;
      y = r.top;
    }
    x = Math.min(x, window.innerWidth - box.width - 8);
    y = Math.min(y, window.innerHeight - box.height - 8);
    $tip.style.left = `${Math.max(8, x)}px`;
    $tip.style.top = `${Math.max(8, y)}px`;
  }
  const hideTip = () => { $tip.hidden = true; };

  // ── Đăng nhập ───────────────────────────────────────────────────────────
  let pollTimer = null;
  function showLogin(note) {
    clearTimeout(pollTimer);
    const box = h('div', { class: 'card login' },
      h('h1', null, 'Theo dõi Lark MCP'),
      h('p', { class: 'muted' }, 'Đăng nhập bằng tài khoản Lark. Chỉ quản trị viên được thêm vào danh sách mới xem được.'),
      h('button', { class: 'primary', onclick: startLogin }, 'Đăng nhập bằng Lark'),
      note || null,
    );
    $app.replaceChildren(box);
  }

  async function startLogin(ev) {
    const btn = ev.currentTarget;
    btn.disabled = true;
    let f;
    try {
      const res = await fetch('/admin/login/start', { method: 'POST', credentials: 'same-origin' });
      f = await res.json();
      if (!res.ok) throw new Error(f.error || res.status);
    } catch (e) {
      btn.disabled = false;
      return showLogin(h('p', { class: 'notice' }, `Không bắt đầu được: ${e.message}`));
    }
    const status = h('p', { class: 'muted' }, 'Đang chờ bạn xác nhận trên Lark…');
    $app.replaceChildren(h('div', { class: 'card login' },
      h('h1', null, 'Xác nhận trên Lark'),
      h('p', { class: 'muted' }, 'Mở trang dưới đây, kiểm tra mã khớp rồi bấm Đồng ý.'),
      h('div', { class: 'code' }, f.userCode),
      h('p', null, h('a', { href: f.verifyUrl, target: '_blank', rel: 'noopener noreferrer' }, 'Mở trang xác nhận Lark ↗')),
      status,
    ));
    const poll = async () => {
      let r;
      try {
        r = await (await fetch(`/admin/login/poll?flow=${encodeURIComponent(f.flow)}`, { credentials: 'same-origin' })).json();
      } catch {
        r = { status: 'pending' };
      }
      if (r.status === 'pending') { pollTimer = setTimeout(poll, 3000); return; }
      if (r.status === 'done') return boot();
      if (r.status === 'denied') {
        return showLogin(h('div', { class: 'notice' },
          h('p', { style: 'margin:0 0 6px' }, `${r.name || 'Tài khoản này'} chưa có quyền xem dashboard.`),
          h('p', { style: 'margin:0 0 6px' }, 'Gửi mã open_id dưới đây cho người quản trị server để thêm vào ADMIN_OPEN_IDS:'),
          h('code', { class: 'mono' }, r.openId),
        ));
      }
      showLogin(h('p', { class: 'notice' }, r.status === 'expired' ? 'Mã đã hết hạn, đăng nhập lại.' : `Lỗi: ${r.message || 'không rõ'}`));
    };
    pollTimer = setTimeout(poll, 3000);
  }

  // ── Khung trang ─────────────────────────────────────────────────────────
  let $body, $chips, $tiles, $daily, $errs, $tools, $people, $tabs, $panel, $from, $to, $presetBtns;

  function shell() {
    const presets = [['1', 'Hôm nay'], ['7', '7 ngày'], ['30', '30 ngày'], ['90', '90 ngày']];
    $presetBtns = presets.map(([v, label]) => h('button', {
      type: 'button', 'aria-pressed': String(state.preset === v),
      onclick: () => { state.preset = v; state.to = todayStr(); state.from = addDays(state.to, -(Number(v) - 1)); syncFilters(); reload(); },
    }, label));
    $from = h('input', { type: 'date', value: state.from, 'aria-label': 'Từ ngày', onchange: (e) => { if (e.target.value) { state.from = e.target.value; state.preset = ''; syncFilters(); reload(); } } });
    $to = h('input', { type: 'date', value: state.to, 'aria-label': 'Đến ngày', onchange: (e) => { if (e.target.value) { state.to = e.target.value; state.preset = ''; syncFilters(); reload(); } } });
    let deb;
    const search = h('input', { type: 'search', placeholder: 'Tìm người dùng, tool, open_id…', 'aria-label': 'Tìm kiếm', value: state.q,
      oninput: (e) => { clearTimeout(deb); deb = setTimeout(() => { state.q = e.target.value.trim(); reload(); }, 350); } });
    const status = h('select', { 'aria-label': 'Kết quả', onchange: (e) => { state.status = e.target.value; reload(); } },
      h('option', { value: '' }, 'Mọi kết quả'), h('option', { value: 'ok' }, 'Chỉ thành công'), h('option', { value: 'err' }, 'Chỉ lỗi'));
    const canary = h('label', null, h('input', { type: 'checkbox', onchange: (e) => { state.canary = e.target.checked; reload(); } }), 'Gồm canary');
    $chips = h('span', { style: 'display:contents' });

    $tiles = h('div', { class: 'tiles' });
    $daily = h('div', { class: 'card' });
    $errs = h('div', { class: 'card' });
    $tools = h('div', { class: 'card' });
    $people = h('div', { class: 'card' });
    $tabs = h('div', { class: 'tabs', role: 'tablist' });
    $panel = h('div', { class: 'card panel', role: 'tabpanel' });

    $body = h('div', null,
      h('div', { class: 'top' },
        h('div', null, h('h1', null, 'Theo dõi sử dụng Lark MCP'), h('p', { class: 'muted' }, `Nguồn: Postgres (${me.schema}) · giờ Việt Nam`)),
        h('div', { class: 'who' }, h('span', { class: 'muted' }, me.name || me.openId),
          h('button', { class: 'ghost', onclick: async () => { await fetch('/admin/logout', { method: 'POST', credentials: 'same-origin' }); showLogin(); } }, 'Đăng xuất')),
      ),
      h('div', { class: 'filters' },
        h('div', { class: 'seg', role: 'group', 'aria-label': 'Khoảng thời gian' }, $presetBtns),
        $from, h('span', { class: 'muted' }, '→'), $to, search, status, canary, $chips,
        h('button', { onclick: () => reload() }, 'Làm mới'),
      ),
      $tiles,
      h('div', { class: 'grid2' }, $daily, $errs),
      h('div', { class: 'grid2 even' }, $tools, $people),
      $tabs, $panel,
    );
    $app.replaceChildren($body);
    syncFilters();
  }

  function syncFilters() {
    $presetBtns.forEach((b, i) => b.setAttribute('aria-pressed', String(['1', '7', '30', '90'][i] === state.preset)));
    $from.value = state.from;
    $to.value = state.to;
    const chips = [];
    if (state.tool) chips.push(['Tool', state.tool, () => { state.tool = ''; }]);
    if (state.user) chips.push(['Người dùng', state.userName || state.user, () => { state.user = ''; state.userName = ''; }]);
    $chips.replaceChildren(...chips.map(([k, v, clear]) => h('span', { class: 'chip' }, `${k}: ${v}`,
      h('button', { 'aria-label': `Bỏ lọc ${k}`, onclick: () => { clear(); syncFilters(); reload(); } }, '×'))));
  }

  // ── Ô số liệu ──────────────────────────────────────────────────────────
  function delta(cur, prev, label) {
    if (prev === null || prev === undefined) return '';
    if (!prev) return `${label}: ${int(prev)}`;
    const d = Math.round(((cur - prev) / prev) * 100);
    return `${label}: ${int(prev)} (${d > 0 ? '▲ +' : d < 0 ? '▼ ' : ''}${d}%)`;
  }
  function renderTiles(sum) {
    const k = sum.kpi;
    const p = k.prev || {};
    const tile = (label, value, sub, hero) => h('div', { class: `card tile${hero ? ' hero' : ''}` },
      h('div', { class: 'label' }, label), h('div', { class: 'value' }, value), h('div', { class: 'delta' }, sub));
    $tiles.replaceChildren(
      tile('Lượt gọi tool', int(k.calls), delta(k.calls, p.calls, `${sum.range.days} ngày trước đó`), true),
      tile('Người dùng hoạt động', int(k.users), delta(k.users, p.users, 'kỳ trước')),
      tile('Tỉ lệ lỗi', pct(k.errors, k.calls), `${int(k.errors)} lượt lỗi · kỳ trước ${pct(p.errors, p.calls)}`),
      tile('Thời gian xử lý (trung vị)', ms(k.p50), `95% lượt gọi dưới ${ms(k.p95)}`),
    );
  }

  // ── Biểu đồ cột chồng theo ngày ─────────────────────────────────────────
  function niceMax(v) {
    if (v <= 4) return 4;
    const p = 10 ** Math.floor(Math.log10(v));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= v) return m * p;
    return 10 * p;
  }
  function topRounded(x, y, w, hgt, r) {
    r = Math.min(r, hgt, w / 2);
    return `M${x},${y + hgt}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + hgt}Z`;
  }
  function renderDaily(sum) {
    const byDay = new Map(sum.daily.map((d) => [d.d, d]));
    const days = [];
    for (let d = sum.range.from; d <= sum.range.to; d = addDays(d, 1)) days.push(byDay.get(d) || { d, ok: 0, err: 0 });

    const toggle = h('button', { class: 'ghost', onclick: () => { state.chartTable = !state.chartTable; renderDaily(sum); } }, state.chartTable ? 'Xem biểu đồ' : 'Xem bảng');
    const head = h('div', { class: 'card-head' },
      h('div', null, h('h2', null, 'Lượt gọi theo ngày'), h('p', { class: 'sub' }, 'Mỗi cột một ngày; phần đỏ là lượt lỗi')),
      h('div', { class: 'legend' }, h('span', null, h('i', { style: 'background:var(--series-1)' }), 'Thành công'), h('span', null, h('i', { style: 'background:var(--critical)' }), 'Lỗi'), toggle),
    );

    if (state.chartTable) {
      $daily.replaceChildren(head, h('table', null,
        h('thead', null, h('tr', null, h('th', null, 'Ngày'), h('th', { class: 'num' }, 'Thành công'), h('th', { class: 'num' }, 'Lỗi'), h('th', { class: 'num' }, 'Tổng'))),
        h('tbody', null, days.map((d) => h('tr', null, h('td', null, fmtDay.format(new Date(`${d.d}T00:00:00Z`))), h('td', { class: 'num' }, int(d.ok)), h('td', { class: 'num' }, int(d.err)), h('td', { class: 'num' }, int(d.ok + d.err))))),
      ));
      return;
    }

    const W = 720, H = 230, L = 40, R = 8, T = 10, B = 26;
    const pw = W - L - R, ph = H - T - B;
    const max = niceMax(Math.max(0, ...days.map((d) => d.ok + d.err)));
    const y = (v) => T + ph - (v / max) * ph;
    const band = pw / days.length;
    const bw = Math.max(2, Math.min(24, band * 0.62));
    const GAP = 2;

    const svg = s('svg', { class: 'chart', viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': `Lượt gọi theo ngày, ${days.length} ngày, cao nhất ${int(Math.max(...days.map((d) => d.ok + d.err)))} lượt` });
    for (let i = 0; i <= 4; i++) {
      const v = (max / 4) * i;
      const yy = Math.round(y(v)) + 0.5;
      svg.append(s('line', { class: i ? 'gridline' : 'baseline', x1: L, x2: W - R, y1: yy, y2: yy }));
      svg.append(s('text', { x: L - 6, y: yy + 4, 'text-anchor': 'end' }, v >= 10000 ? `${Math.round(v / 1000)}K` : int(v)));
    }
    const every = Math.ceil(days.length / 10);
    days.forEach((d, i) => {
      const cx = L + band * i + band / 2;
      const x = cx - bw / 2;
      const g = s('g', { class: 'col', tabindex: '0', 'aria-label': `${ddmm(d.d)}: ${d.ok} thành công, ${d.err} lỗi` });
      g.append(s('rect', { class: 'hit', x: L + band * i, y: T, width: band, height: ph }));
      const hOk = (d.ok / max) * ph;
      const hErr = (d.err / max) * ph;
      const base = T + ph;
      if (d.ok) {
        const top = !d.err;
        g.append(top ? s('path', { class: 'ok', d: topRounded(x, base - hOk, bw, hOk, 4) }) : s('rect', { class: 'ok', x, y: base - hOk, width: bw, height: hOk }));
      }
      if (d.err) {
        const y0 = base - hOk - (d.ok ? GAP : 0) - hErr;
        g.append(s('path', { class: 'err', d: topRounded(x, y0, bw, Math.max(1, hErr), 4) }));
      }
      const tip = (ev) => showTip(ev, fmtDay.format(new Date(`${d.d}T00:00:00Z`)), [
        { color: 'var(--series-1)', value: int(d.ok), label: 'thành công' },
        { color: 'var(--critical)', value: int(d.err), label: 'lỗi' },
        { color: 'transparent', value: int(d.ok + d.err), label: 'tổng' },
      ]);
      g.addEventListener('pointermove', tip);
      g.addEventListener('focus', tip);
      g.addEventListener('pointerleave', hideTip);
      g.addEventListener('blur', hideTip);
      svg.append(g);
      if (i % every === 0 || days.length <= 10) svg.append(s('text', { x: cx, y: H - 8, 'text-anchor': 'middle' }, ddmm(d.d)));
    });
    const total = days.reduce((a, d) => a + d.ok + d.err, 0);
    $daily.replaceChildren(head, total ? svg : h('p', { class: 'empty' }, 'Chưa có lượt gọi nào trong khoảng này.'));
  }

  // ── Danh sách thanh ngang ──────────────────────────────────────────────
  function barList(card, title, sub, rows, { name, value, note, pick, err, mono }) {
    const max = Math.max(1, ...rows.map(value));
    const list = h('ul', { class: 'bars' }, rows.map((r) => h('li', null,
      pick
        ? h('button', { class: `name${mono ? ' mono' : ''}`, title: `Lọc theo ${name(r)}`, onclick: () => pick(r) }, name(r))
        : h('span', { class: mono ? 'mono' : '', title: note ? note(r, true) : name(r), style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap' }, name(r)),
      // Thanh và nhãn số cùng nằm trong một làn: độ dài thanh là % của ĐÚNG
      // làn đó, nhãn đặt ngay sau đầu thanh — tỉ lệ đúng mà số vẫn ở mũi thanh.
      h('div', { class: 'track' }, h('div', { class: 'lane' },
        h('div', { class: `bar${err ? ' err' : ''}`, style: `width:${(value(r) / max) * 100}%` }),
        h('span', { class: 'val', style: `left:calc(${(value(r) / max) * 100}% + 8px)` }, int(value(r)), note ? h('small', null, note(r)) : null))),
    )));
    card.replaceChildren(h('div', { class: 'card-head' }, h('div', null, h('h2', null, title), h('p', { class: 'sub' }, sub))),
      rows.length ? list : h('p', { class: 'empty' }, 'Không có dữ liệu.'));
  }

  function renderLists(sum) {
    barList($tools, 'Tool dùng nhiều nhất', 'Bấm tên để lọc cả trang theo tool đó', sum.tools, {
      name: (r) => r.tool_name, value: (r) => r.n, mono: true,
      note: (r) => (r.err ? ` · ${int(r.err)} lỗi` : ''),
      pick: (r) => { state.tool = r.tool_name; syncFilters(); reload(); },
    });
    barList($people, 'Người dùng nhiều nhất', 'Bấm tên để xem riêng người đó', sum.people, {
      name: (r) => r.user_name || r.open_id, value: (r) => r.n,
      note: (r) => ` · ${ago(r.last_call)}`,
      pick: (r) => { state.user = r.open_id; state.userName = r.user_name || r.open_id; syncFilters(); reload(); },
    });
    barList($errs, 'Lỗi theo mã Lark', 'Rê chuột lên mã để xem thông báo lỗi mẫu', sum.errors, {
      name: (r) => r.code, value: (r) => r.n, mono: true, err: true,
      note: (r, full) => (full ? r.sample || '' : ''),
    });
  }

  // ── Bảng nhật ký / người dùng ───────────────────────────────────────────
  function prettyArgs(a) {
    try { return JSON.stringify(JSON.parse(a), null, 2); } catch { return a; }
  }
  function renderTabs(logCount, userCount) {
    const tab = (id, label) => h('button', { role: 'tab', 'aria-selected': String(state.tab === id),
      onclick: () => { state.tab = id; state.page = 1; reloadTable(); } }, label);
    $tabs.replaceChildren(tab('logs', `Nhật ký (${int(logCount)})`), tab('users', `Người dùng (${int(userCount)})`));
  }

  function renderLogs(data) {
    const pages = Math.max(1, Math.ceil(data.total / data.pageSize));
    const rows = data.rows.map((r) => h('tr', null,
      h('td', { class: 'when' }, dt(r.created_at)),
      h('td', { class: 'nowrap' }, r.user_name || h('span', { class: 'mono' }, r.open_id || '—'), r.client_app ? h('div', { class: 'muted', style: 'font-size:12px' }, r.client_app) : null),
      h('td', null, h('button', { class: 'ghost tool', style: 'min-height:0', title: 'Lọc theo tool này', onclick: () => { state.tool = r.tool_name; syncFilters(); reload(); } }, r.tool_name)),
      h('td', null, h('span', { class: `badge ${r.ok ? 'ok' : 'err'}` }, r.ok ? 'Thành công' : 'Lỗi')),
      h('td', { class: 'num' }, ms(r.duration_ms)),
      h('td', null,
        r.args ? h('details', null, h('summary', null, r.args.slice(0, 90)), h('pre', { class: 'args mono' }, prettyArgs(r.args))) : h('span', { class: 'muted' }, '—'),
        r.ok ? null : h('div', { class: 'errmsg' }, `${r.lark_code ? `[${r.lark_code}] ` : ''}${r.error_msg || ''}`)),
    ));
    $panel.replaceChildren(
      h('table', null,
        h('thead', null, h('tr', null, ['Thời gian', 'Người dùng', 'Tool', 'Kết quả', 'Thời lượng', 'Nội dung'].map((t, i) => h('th', { class: i === 4 ? 'num' : '' }, t)))),
        h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 6, class: 'empty' }, 'Không có lượt gọi nào khớp bộ lọc.')))),
      data.total > data.pageSize ? h('div', { class: 'pager' },
        h('button', { disabled: data.page <= 1, onclick: () => { state.page--; reloadTable(); } }, 'Trước'),
        `Trang ${data.page} / ${pages} · ${int(data.total)} lượt`,
        h('button', { disabled: data.page >= pages, onclick: () => { state.page++; reloadTable(); } }, 'Sau')) : null,
    );
  }

  const STATUS = { active: ['ok', 'Đang kết nối'], revoked: ['err', 'Đã thu hồi'], inactive: ['', 'Ngừng dùng'] };
  function renderUsers(data) {
    const rows = data.rows.map((r) => {
      const [cls, label] = STATUS[r.status] || ['', r.status];
      return h('tr', null,
        h('td', { class: 'nowrap' }, r.username || '—', h('div', { class: 'muted mono', style: 'font-size:11.5px' }, r.user_id)),
        h('td', null, r.client_app || '—'),
        h('td', { class: 'when' }, dt(r.installed_at)),
        h('td', { class: 'when' }, dt(r.last_seen), h('div', { class: 'muted', style: 'font-size:12px' }, ago(r.last_seen))),
        h('td', { class: 'num' }, int(r.calls)),
        h('td', { class: 'num' }, r.errors ? int(r.errors) : '—'),
        h('td', null, h('span', { class: `badge ${cls}` }, label)),
      );
    });
    $panel.replaceChildren(h('table', null,
      h('thead', null, h('tr', null, ['Người dùng', 'Ứng dụng', 'Kết nối lần đầu', 'Hoạt động cuối', 'Lượt gọi (trong kỳ)', 'Lỗi', 'Trạng thái'].map((t, i) => h('th', { class: i === 4 || i === 5 ? 'num' : '' }, t)))),
      h('tbody', null, rows.length ? rows : h('tr', null, h('td', { colspan: 7, class: 'empty' }, 'Chưa có ai kết nối.')))));
  }

  // ── Tải dữ liệu ─────────────────────────────────────────────────────────
  function showError(e) {
    if (e.message === 'auth') return;
    $panel.replaceChildren(h('p', { class: 'notice' }, `Không tải được dữ liệu: ${e.message}`));
  }

  async function reloadTable() {
    $body.classList.add('loading');
    try {
      const [logs, users] = await Promise.all([api(`/admin/api/logs?${query({ page: state.page })}`), api(`/admin/api/users?${query()}`)]);
      renderTabs(logs.total, users.rows.length);
      state.tab === 'logs' ? renderLogs(logs) : renderUsers(users);
    } catch (e) { showError(e); } finally { $body.classList.remove('loading'); }
  }

  async function reload() {
    state.page = 1;
    hideTip();
    $body.classList.add('loading');
    try {
      const sum = await api(`/admin/api/summary?${query()}`);
      renderTiles(sum);
      renderDaily(sum);
      renderLists(sum);
    } catch (e) { showError(e); }
    await reloadTable();
  }

  async function boot() {
    try {
      me = await api('/admin/api/me');
    } catch { return; }
    if (!me.db) {
      $app.replaceChildren(h('div', { class: 'card login' }, h('h1', null, 'Chưa có dữ liệu'), h('p', { class: 'muted' }, 'Server chưa cấu hình LOG_DATABASE_URL nên chưa ghi log vào Postgres.')));
      return;
    }
    shell();
    reload();
  }

  boot();
})();
