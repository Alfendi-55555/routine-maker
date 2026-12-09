/* 루틴메이커 화면 모듈: 화면 그리기와 입력 처리.
 * 계산은 Calc, 저장은 Store에 맡긴다. 사용자 입력은 textContent로만 넣는다(innerHTML 사용 안 함).
 */
(function () {
  'use strict';

  const C = window.Calc;
  const S = window.Store;
  const BASE_CATEGORIES = ['과제', '공부', '복습', '시험 준비', '팀플', '기타'];
  const TABS = ['today', 'calendar', 'routines', 'review'];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0];
  const KIND_ORDER = ['수업', '통학', '알바', '기타'];
  const KIND_CLASS = { 수업: 'k-class', 통학: 'k-commute', 알바: 'k-work', 기타: 'k-etc' };
  const kindClass = (kind) => KIND_CLASS[kind] || 'k-etc';
  /* 고정 일정 종류: 정해진 4가지(공휴일 설정·칸 색과 묶여 있음)를 칩 모양 라디오로 */
  const BLOCK_KINDS = ['수업', '통학', '알바', '기타'];
  function blockKind() { const el = document.querySelector('input[name="bKind"]:checked'); return el ? el.value : '기타'; }
  function setBlockKind(k) { const v = BLOCK_KINDS.includes(k) ? k : '기타'; document.querySelectorAll('input[name="bKind"]').forEach((el) => { el.checked = el.value === v; }); }

  let state = S.empty();
  const ui = {
    rtKind: 'all', // 루틴 목록 종류 필터 (all · time · situation · anytime)
    rtQuery: '', // 루틴 목록 검색어
    tab: 'today',
    panel: null,          // 루틴 항목 안의 작은 입력칸 { routineId, mode: 'start'|'manual' }
    editBlock: null,
    editRoutine: null,
    pendingImport: null,
    editRecord: null,     // 고치는 중인 기록 id
    routine: null,        // 루틴 탭에서 상세로 연 루틴 id (#routine-<id>)
    editWhere: 'review',  // 기록 고치기 칸을 연 곳: review | detail
    recLimit: { id: null, n: 10 },
    steps: {},            // 예상을 단계로 나눈 입력 상태 { task, panel }
    tt: null,             // 시간표 사진으로 넣기 상태 { stage: pick|busy|review|error, preview, rows, msg }
    ttReturn: null,
    revWeek: null,
    gapOpen: null,
    gapHelp: false,       // 예상과 실제 안내를 펼쳤는지        // 돌아보기 예상과 실제에서 펼친 다른 활동 카테고리        // 돌아보기에 보이는 주 (월요일) // 루틴 상세 기록 목록에 보이는 개수
    calView: 'week',      // 캘린더 보기: week(기본) | month
    calWeek: null,        // 주 보기에 보이는 주 (월요일)
    calMonth: null,       // 월 보기에 보이는 달 (그달 1일)
    calSel: null,         // 캘린더에서 고른 날 'YYYY-MM-DD'
    lastMinute: -1
  };
  let timerTick = null;
  let lastAnnounced = -1;

  // ---------- 작은 도구 ----------
  const $ = (id) => document.getElementById(id);
  /* 넓은 화면(데스크톱): 왼쪽 메뉴 + 여러 칸 배치 */
  const WIDE = window.matchMedia ? window.matchMedia('(min-width: 1024px)') : { matches: false };
  const isWide = () => WIDE.matches;

  function h(tag, props, ...kids) {
    const el = document.createElement(tag);
    if (props) {
      for (const [k, v] of Object.entries(props)) {
        if (v == null || v === false) continue;
        if (k === 'class') el.className = v;
        else if (k.startsWith('on') && typeof v === 'function') el.addEventListener(k.slice(2), v);
        else if (v === true) el.setAttribute(k, '');
        else el.setAttribute(k, v);
      }
    }
    for (const c of kids.flat(Infinity)) {
      if (c == null || c === false) continue;
      el.append(c.nodeType ? c : String(c));
    }
    return el;
  }

  /* 연필 아이콘 버튼 (고치기). 지우기는 고치기 창 안에서 */
  function pencilBtn(label, onclick, cls) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18');
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.8'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', 'M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z');
    svg.append(path);
    return h('button', { type: 'button', class: 'icon-btn' + (cls ? ' ' + cls : ''), 'aria-label': label, title: '고치기', onclick }, svg);
  }

  function uid(prefix) { return prefix + '_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); }
  function q(name) { return '‘' + name + '’'; }
  function daysText(days) { return DAY_ORDER.filter((d) => days.includes(d)).map((d) => C.DAY_NAMES[d]).join('·'); }
  function perWeekText(n) { return n == null ? '상황이 올 때마다' : n === 7 ? '매일' : '주 ' + n + '회'; }
  /* 루틴 호칭: 시각 루틴 · 상황 루틴 · 아무 때나 루틴 */
  const KIND_NAMES = { time: '시각 루틴', situation: '상황 루틴', anytime: '아무 때나 루틴' };
  function kindName(r) { return KIND_NAMES[C.routineKind(r)]; }
  /* 얼마나 자주: 상황 루틴은 늘 "상황이 올 때마다" */
  function daysGoal(days) {
    const set = new Set(days);
    if (set.size === 7) return '매일';
    if (set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d))) return '평일';
    if (set.size === 2 && set.has(0) && set.has(6)) return '주말';
    return daysText(days);
  }
  function goalText(r) {
    const sc = C.scheduleOf(r);
    if (sc === 'situation') return '상황이 올 때마다';
    if (sc === 'days') return daysGoal(r.days);
    return perWeekText(r.perWeek) + ' (요일 자유)';
  }
  /* 그 주(기본: 이번 주)에 해야 할 날 수: 요일 루틴은 그 요일 수, 주 N회 루틴은 N.
   * 요일 루틴을 주 중간에 만들었다면 만든 날부터 센다 */
  function weekTarget(r, ws) {
    if (C.scheduleOf(r) !== 'days') return r.perWeek;
    ws = ws || C.startOfWeek(new Date(Date.now() - shift() * 60000));
    const we = C.addDays(ws, 7);
    const made = C.startOfDay(new Date(Date.parse(r.createdAt) - shift() * 60000));
    if (made <= ws) return r.days.length;
    let n = 0;
    for (let d = new Date(made); d < we; d = C.addDays(d, 1)) if (r.days.includes(d.getDay())) n += 1;
    return n;
  }
  /* 받침에 맞는 조사: josa('집 정리', '은', '는') → '는'. 받침을 알 수 없으면 '은(는)' */
  /* (으)로: 받침이 없거나 ㄹ 받침이면 '로' */
  function ro(word) {
    const c = String(word).replace(/[^가-힣]/g, '').slice(-1);
    if (!c) return '(으)로';
    const t = (c.charCodeAt(0) - 0xac00) % 28;
    return t === 0 || t === 8 ? '로' : '으로';
  }
  function josa(word, withB, without) {
    const c = String(word).replace(/[^가-힣0-9]/g, '').slice(-1);
    if (!c) return withB + '(' + without + ')';
    const has = /[0-9]/.test(c) ? '0136780'.includes(c) : (c.charCodeAt(0) - 0xac00) % 28 !== 0;
    return has ? withB : without;
  }
  /* 연속 N일이 / N번이 / N주가 */
  function streakText(st) { return st.current > 0 ? '연속 ' + st.current + st.unit : ''; }
  function sitWeekText(occ, hit) { return occ ? '이번 주 상황 ' + occ + '번 중 ' + hit + '번' : '이번 주는 아직 상황이 없어요'; }
  function dateText(iso) {
    const d = new Date(iso);
    return (d.getMonth() + 1) + '/' + d.getDate() + ' (' + C.DAY_NAMES[d.getDay()] + ')';
  }
  function clockText(iso) { return C.fmtHM(C.minutesOfDay(iso)); }
  function ratioText(r) {
    if (!isFinite(r)) return '';
    if (r >= 0.95 && r <= 1.05) return '예상과 비슷';
    // 예상보다 짧으면 퍼센트로 (1분/45분이 "0.0배"로 보이지 않게), 길면 배수로
    if (r < 1) return '예상의 ' + Math.max(1, Math.round(r * 100)) + '%';
    return '예상의 ' + r.toFixed(1) + '배';
  }
  function measureText(m) {
    if (m.type === 'fixed') return '늘 ' + m.amount + m.unit;
    if (m.type === 'count') return m.unit + ' 수를 셈';
    return '셀 수 없음 (그날 예상과 비교)';
  }
  function findRoutine(id) { return state.routines.find((r) => r.id === id) || null; }
  function findBlock(id) { return state.blocks.find((b) => b.id === id) || null; }
  function hasAnyData() { return state.blocks.length || state.routines.length || state.records.length || state.active; }

  /* 시작 신호를 "~하면" 문장으로 */
  function anchorPhrase(r) {
    const a = r.anchor;
    if (!a) return '빈 시간 아무 때나';
    if (a.type === 'time') return a.time + '이 되면';
    if (a.type === 'block') { const b = findBlock(a.blockId); return b ? q(b.name) + ' 끝나면' : '빈 시간 아무 때나'; }
    if (a.type === 'routine') { const x = findRoutine(a.routineId); return x ? q(x.name) + ' 끝내면' : '빈 시간 아무 때나'; }
    if (a.type === 'situation') return q(a.label) + ' 상황이 되면';
    if (a.type === 'dayoff') return '쉬는 날이면';
    return '빈 시간 아무 때나';
  }

  /* 시작 지연 문장의 기준점: "‘자료구조’ 끝" / "22:00" / "‘집 도착’" */
  function anchorLabel(r) {
    const a = r.anchor;
    if (!a) return '시작 신호';
    if (a.type === 'time') return a.time;
    if (a.type === 'block') { const b = findBlock(a.blockId); return b ? q(b.name) + ' 끝' : '시작 신호'; }
    if (a.type === 'routine') { const x = findRoutine(a.routineId); return x ? q(x.name) + ' 끝' : '시작 신호'; }
    if (a.type === 'situation') return q(a.label);
    return '시작 신호';
  }

  // ---------- 상태 안내 ----------
  /* action: { label, onclick } — 예: 지운 기록 되돌리기 */
  function showStatus(kind, title, body, action) {
    // 설정·고정 일정 편집 창이 열려 있으면 창 안에도 같은 안내를 보여 준다 (창 뒤의 안내는 안 보이므로)
    [['settingsDialog', 'settingsStatus'], ['blocksDialog', 'blocksStatus']].forEach(([dlg, id]) => {
      const sd = $(dlg), box = $(id);
      if (!sd || !sd.open || !box) return;
      box.className = 'status ' + kind;
      box.replaceChildren(...[h('strong', null, title), body ? h('span', null, body) : null,
        action ? h('span', null, h('button', { type: 'button', class: 'btn small', onclick: action.onclick }, action.label)) : null].filter(Boolean));
    });
    const el = $('status');
    clearTimeout(statusTimer);
    const toast = kind === 'info';
    el.className = 'status ' + kind + (toast ? ' toast' : '');
    el.replaceChildren(...[h('strong', null, title), body ? h('span', null, body) : null,
      action ? h('span', null, h('button', { type: 'button', class: 'btn small', id: 'statusAction', onclick: action.onclick }, action.label)) : null,
      toast ? h('button', { type: 'button', class: 'toast-close', 'aria-label': '안내 닫기', onclick: clearStatus }, '×') : null]
      .filter(Boolean));
    // 안내는 4초(되돌리기가 있으면 8초) 뒤 사라진다. 마우스를 올리거나 초점이 안에 있으면 기다린다
    if (toast) statusTimer = setTimeout(function hide() {
      if (el.matches(':hover') || el.contains(document.activeElement)) { statusTimer = setTimeout(hide, 1500); return; }
      clearStatus();
    }, action ? 8000 : 4000);
  }
  let statusTimer = null;

  // ---------- 공휴일 (data/holidays.json, GitHub Actions가 매달 갱신) ----------
  const holidays = { list: [], updatedAt: null, status: 'loading' }; // status: loading | ok | empty | error

  /* 그날의 공휴일 이름과, 공휴일에 쉬는 종류를 뺀 고정 일정 */
  function dayContext(L) {
    const name = C.holidayName(holidays.list, L.day);
    const off = C.holidayOff(state.settings);
    return { holiday: name, off, blocks: C.blocksForDay(state.blocks, !!name, off) };
  }
  /* 상황 루틴 계산에 쓰는 재료 */
  function sitEnv(now) {
    return {
      blocks: state.blocks, records: state.records, events: state.events || [], holidays: holidays.list,
      off: C.holidayOff(state.settings), shift: shift(), now: now || new Date()
    };
  }
  /* 오늘의 시작 신호: 언제(plannedMin), 오늘 신호가 있는지(today).
   * 앵커 일정이 공휴일이라 쉬는 날이면 오늘은 앵커가 없는 날로 본다 */
  function anchorFor(r, L, ctx) {
    const t = r.anchor && r.anchor.type;
    if (t === 'routine' || t === 'situation' || t === 'dayoff') return C.situationToday(r, sitEnv(), L.day);
    const a = C.anchorToday(r, state.blocks, L.weekday, L.shift);
    if (ctx.holiday && a.type === 'block' && a.today && ctx.off.includes(a.block.kind)) {
      return Object.assign({}, a, { today: false, holiday: true, plannedMin: null });
    }
    return a;
  }
  function loadHolidays() {
    fetch('data/holidays.json', { cache: 'no-cache' })
      .then((res) => { if (!res.ok) throw new Error('http'); return res.json(); })
      .then((d) => {
        if (!C.validHolidays(d)) throw new Error('shape');
        holidays.list = d.holidays;
        holidays.updatedAt = d.updatedAt || null;
        holidays.status = d.holidays.length ? 'ok' : 'empty';
      })
      .catch(() => { holidays.status = 'error'; })
      .then(() => { renderToday(); renderCalendar(); renderReview(); renderHolidayInfo(); });
  }
  function holidayStatusText() {
    return {
      loading: '공휴일 정보를 불러오는 중이에요.',
      ok: '공휴일 정보: 한국천문연구원 특일 정보 · ' + (holidays.updatedAt || '') + ' 갱신',
      empty: '공휴일 정보가 아직 없어요. 저장소에 공공데이터포털 인증키를 넣으면 GitHub Actions가 받아 와요.',
      error: '공휴일 정보를 불러오지 못했어요. index.html을 파일로 열면 불러올 수 없고, 배포된 주소에서는 자동으로 반영돼요.'
    }[holidays.status];
  }
  function renderHolidayInfo() {
    const el = $('holidayInfo');
    if (el) el.textContent = holidayStatusText();
  }

  // ========== 캘린더 ==========
  /* 주 보기(기본): 시간표처럼 고정 일정(회색)·한 루틴(루틴 색)·할 차례(점선). 월 보기: 공휴일과 기록한 날.
   * 아래에는 매주 반복되는 고정 일정 목록 (예전 주간 틀) */
  function renderCalendar() {
    const box = $('calendarDyn');
    if (!box) return;
    const L = nowL();
    const todayKey = C.dayKey(L.day);
    if (!ui.calSel) ui.calSel = todayKey;
    const byDay = {};
    state.records.forEach((r) => { const k = C.logicalKey(r.startedAt, L.shift); (byDay[k] = byDay[k] || []).push(r); });
    const hmap = {};
    holidays.list.forEach((x) => { hmap[x.date] = x.name; });

    const setView = (v) => { ui.calView = v; renderCalendar(); const b = document.querySelector('.view-toggle [aria-pressed="true"]'); if (b) b.focus(); };
    const toggle = h('div', { class: 'view-toggle', role: 'group', 'aria-label': '보기' },
      h('button', { type: 'button', 'aria-pressed': String(ui.calView === 'week'), onclick: () => setView('week') }, '주'),
      h('button', { type: 'button', 'aria-pressed': String(ui.calView === 'month'), onclick: () => setView('month') }, '월'));

    const nodes = [h('h2', { class: 'sr-only' }, '캘린더')];
    if (ui.calView === 'month') nodes.push(monthView(L, todayKey, byDay, hmap, toggle));
    else nodes.push(weekView(L, todayKey, byDay, hmap, toggle)[0]);
    const view = nodes.pop();
    nodes.push(h('div', { class: 'cols cal-cols' },
      h('div', { class: 'col-main' }, view),
      h('aside', { class: 'col-side', 'aria-label': '고른 날' }, calendarDay(ui.calSel, hmap, byDay))));
    box.replaceChildren(...nodes);
  }

  function monthView(L, todayKey, byDay, hmap, toggle) {
    if (!ui.calMonth) ui.calMonth = new Date(L.day.getFullYear(), L.day.getMonth(), 1);
    const y = ui.calMonth.getFullYear(), mo = ui.calMonth.getMonth();
    const first = new Date(y, mo, 1);
    const gridStart = C.addDays(first, -C.mondayIndex(first));
    const weeks = Math.ceil((C.mondayIndex(first) + new Date(y, mo + 1, 0).getDate()) / 7);
    const move = (n) => { ui.calMonth = new Date(y, mo + n, 1); renderCalendar(); };
    const head = h('div', { class: 'cal-head' }, toggle,
      h('div', { class: 'cal-nav' },
        h('button', { type: 'button', class: 'icon-btn', onclick: () => move(-1), 'aria-label': '이전 달' }, svgIcon(ICON_BACK)),
        h('h3', { id: 'calTitle', 'aria-live': 'polite' }, y + '년 ' + (mo + 1) + '월'),
        h('button', { type: 'button', class: 'icon-btn', onclick: () => move(1), 'aria-label': '다음 달' }, svgIcon(ICON_NEXT))),
      h('button', { type: 'button', class: 'btn small', onclick: () => { ui.calMonth = null; ui.calSel = null; renderCalendar(); } }, '오늘'),
      h('button', { type: 'button', class: 'btn small edit-blocks', onclick: () => openBlocks(), 'aria-haspopup': 'dialog' }, svgIcon('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z', 15), '고정 일정 편집'));

    const rows = [];
    for (let w = 0; w < weeks; w++) {
      rows.push(h('tr', null, [0, 1, 2, 3, 4, 5, 6].map((i) => {
        const d = C.addDays(gridStart, w * 7 + i);
        const k = C.dayKey(d);
        const hol = hmap[k];
        const recs = byDay[k] || [];
        const routines = [...new Set(recs.filter((r) => r.routineId && C.countsAsDone(r)).map((r) => r.routineId))].map(findRoutine).filter(Boolean);
        const tasks = recs.filter((r) => r.kind === 'task').length;
        const label = (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + C.DAY_NAMES[d.getDay()] + '요일' +
          (hol ? ', ' + hol : '') + (recs.length ? ', 기록 ' + recs.length + '개' : '') + (k === todayKey ? ', 오늘' : '');
        return h('td', null, h('button', {
          type: 'button',
          class: 'cal-day' + (d.getMonth() === mo ? '' : ' out') + (k === todayKey ? ' today' : '') +
            (k === ui.calSel ? ' sel' : '') + (hol || d.getDay() === 0 ? ' red' : ''),
          'aria-pressed': String(k === ui.calSel), 'aria-label': label,
          onclick: () => {
            ui.calSel = k;
            if (d.getMonth() !== mo) ui.calMonth = new Date(d.getFullYear(), d.getMonth(), 1);
            renderCalendar();
            const again = document.querySelector('.cal-day.sel');
            if (again) again.focus();
          }
        },
        h('span', { class: 'cal-num', 'aria-hidden': 'true' }, String(d.getDate())),
        hol ? h('span', { class: 'cal-hol', 'aria-hidden': 'true' }, hol) : null,
        routines.length || tasks ? h('span', { class: 'cal-dots', 'aria-hidden': 'true' },
          routines.slice(0, 4).map((r) => h('i', { class: rc(r) })), tasks ? h('i', { class: 'task' }) : null) : null));
      })));
    }
    const table = h('table', { class: 'cal' },
      h('caption', { class: 'sr-only' }, y + '년 ' + (mo + 1) + '월 달력'),
      h('thead', null, h('tr', null, DAY_ORDER.map((d) => h('th', { scope: 'col', class: d === 0 ? 'red' : '' }, C.DAY_NAMES[d])))),
      h('tbody', null, rows));
    return h('section', { class: 'card', 'aria-labelledby': 'calTitle' }, head, table,
      h('div', { class: 'legend' }, h('span', { class: 'lg-hol' }, '공휴일'), h('span', { class: 'lg-dot' }, '한 루틴(루틴 색)'), h('span', { class: 'lg-task' }, '다른 활동')),
      holidays.status === 'ok' ? null : h('p', { class: 'hint' }, holidayStatusText()));
  }

  /* 그 주 각 날의 할 차례(아직 안 한 루틴): 시각 루틴은 그 시각, 고정 일정이 끝나면은 그 끝, 다른 루틴을 끝내면은 그 뒤.
   * 쉬는 날이면은 종일 칸. 아무 때나·내가 알려 주는 상황은 시각을 알 수 없어 그리지 않는다 */
  function plannedFor(d, dayBl, isOff) {
    const L = nowL();
    const out = [], allDay = [];
    const notDone = (r) => !C.doneOn(state.records, r.id, d, L.shift);
    state.routines.forEach((r) => {
      const a = r.anchor;
      if (!a || !notDone(r)) return;
      if (a.type === 'time') {
        if (C.scheduleOf(r) === 'days' && !r.days.includes(d.getDay())) return;
        if (C.scheduleOf(r) === 'weekly') return;
        const t = C.toMin(a.time);
        out.push({ r, start: t < L.shift ? t + 1440 : t, len: r.baseMin });
      } else if (a.type === 'block') {
        const b = dayBl.find((x) => x.id === a.blockId);
        if (b) out.push({ r, start: C.toMin(b.end) + state.settings.bufferMin, len: r.baseMin });
      } else if (a.type === 'dayoff' && isOff) allDay.push(r);
    });
    // 다른 루틴을 끝내면: 그 루틴의 할 차례 바로 뒤
    state.routines.forEach((r) => {
      const a = r.anchor;
      if (!a || a.type !== 'routine' || !notDone(r)) return;
      const prev = out.find((p) => p.r.id === a.routineId);
      if (prev) out.push({ r, start: prev.start + prev.len, len: r.baseMin });
    });
    return { out, allDay };
  }

  function weekView(L, todayKey, byDay, hmap, toggle) {
    if (!ui.calWeek) ui.calWeek = C.startOfWeek(L.day);
    const ws = ui.calWeek;
    const days = [0, 1, 2, 3, 4, 5, 6].map((i) => C.addDays(ws, i));
    // 고른 날이 이 주 밖이면 이 주의 오늘(없으면 월요일)로
    const keys = days.map(C.dayKey);
    if (!keys.includes(ui.calSel)) ui.calSel = keys.includes(todayKey) ? todayKey : keys[0];
    const off = C.holidayOff(state.settings);
    const s = state.settings;
    // 보이는 시간: 하루 시작~끝 (고정 일정이 밖에 있으면 넓힌다)
    let ds = C.toMin(s.dayStart), de = C.dayEndMin(s);
    state.blocks.forEach((b) => { ds = Math.min(ds, C.toMin(b.start)); de = Math.max(de, C.toMin(b.end)); });
    ds = Math.floor(ds / 60) * 60; de = Math.ceil(de / 60) * 60;
    // 한 시간 높이: 기본은 촘촘히(하루가 한눈에), '넓게 보기'면 30분 루틴에도 이름이 넉넉히 들어가게
    const roomy = !!state.settings.calRoomy;
    const PX = roomy ? (isWide() ? 60 : 52) : 34;
    const y = (m) => (Math.min(Math.max(m, ds), de) - ds) / 60 * PX;
    const H = (de - ds) / 60 * PX;

    const move = (n) => { ui.calWeek = C.addDays(ws, 7 * n); renderCalendar(); };
    const last = days[6];
    const title = (ws.getMonth() + 1) + '월 ' + ws.getDate() + '일 – ' + (last.getMonth() !== ws.getMonth() ? (last.getMonth() + 1) + '월 ' : '') + last.getDate() + '일';
    const head = h('div', { class: 'cal-head' }, toggle,
      h('div', { class: 'cal-nav' },
        h('button', { type: 'button', class: 'icon-btn', onclick: () => move(-1), 'aria-label': '이전 주' }, svgIcon(ICON_BACK)),
        h('h3', { id: 'calTitle', 'aria-live': 'polite' }, title),
        h('button', { type: 'button', class: 'icon-btn', onclick: () => move(1), 'aria-label': '다음 주' }, svgIcon(ICON_NEXT))),
      h('button', { type: 'button', class: 'btn small', onclick: () => { ui.calWeek = null; ui.calSel = null; renderCalendar(); } }, '오늘'),
      h('button', {
        type: 'button', class: 'btn small cal-zoom', id: 'calZoom', 'aria-pressed': String(roomy),
        title: roomy ? '촘촘히 보기로 돌아가기' : '칸을 세로로 넓게 보기',
        onclick: () => {
          state.settings = Object.assign({}, state.settings, { calRoomy: !roomy });
          commit();
          renderCalendar();
          const b = $('calZoom'); if (b) b.focus();
        }
      }, svgIcon(roomy ? 'M12 9V3M9 6l3 3 3-3M12 15v6M9 18l3-3 3 3M4 12h16' : 'M12 3v18M8 7l4-4 4 4M8 17l4 4 4-4', 15), '넓게 보기'),
      h('button', { type: 'button', class: 'btn small edit-blocks', onclick: () => openBlocks(), 'aria-haspopup': 'dialog' }, svgIcon('M12 20h9M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4 12.5-12.5z', 15), '고정 일정 편집'));

    const heads = [], lanes = [], cols = [];
    let anyAllDay = false;
    days.forEach((d) => {
      const k = C.dayKey(d);
      const hol = hmap[k];
      const dayBl = C.dayBlocks(C.blocksForDay(state.blocks, !!hol, off), d.getDay());
      const isOff = !!hol || dayBl.length === 0;
      heads.push(h('button', {
        type: 'button', class: 'wk-day' + (k === todayKey ? ' today' : '') + (k === ui.calSel ? ' sel' : '') + (hol || d.getDay() === 0 ? ' red' : ''),
        'aria-pressed': String(k === ui.calSel), title: hol || null,
        'aria-label': (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + C.DAY_NAMES[d.getDay()] + '요일' + (hol ? ', ' + hol : '') + (k === todayKey ? ', 오늘' : '') + ' 자세히 보기',
        onclick: () => { ui.calSel = k; renderCalendar(); const b = document.querySelector('.wk-day.sel'); if (b) b.focus(); }
      }, h('span', null, C.DAY_NAMES[d.getDay()]), h('b', null, String(d.getDate()))));

      const items = [];
      // 고정 일정 (공휴일에 쉬는 종류는 뺌)
      dayBl.forEach((b) => {
        const top = y(C.toMin(b.start)), hh = y(C.toMin(b.end)) - top;
        items.push(h('button', {
          type: 'button', tabindex: '-1', class: 'ev fixed ' + kindClass(b.kind), style: 'top:' + top + 'px;height:' + Math.max(6, hh - 1) + 'px',
          title: b.name + ' ' + b.start + '–' + b.end, 'aria-label': C.DAY_NAMES[d.getDay()] + '요일 ' + b.name + ' ' + b.start + '–' + b.end + ', 고정 일정 고치기',
          onclick: () => editBlock(b.id)
        }, hh >= 14 ? evLabel(b.name, hh) : null));
      });
      // 한 기록
      (byDay[k] || []).forEach((r) => {
        const st = (Date.parse(r.startedAt) - d.getTime()) / 60000;
        const top = y(st), hh = y(st + r.actualMin) - top;
        const routine = r.routineId ? findRoutine(r.routineId) : null;
        const label = clockText(r.startedAt) + ' ' + r.name + ' ' + r.actualMin + '분' + (C.countsAsDone(r) ? '' : ' (최소 미만)');
        items.push(h(routine ? 'button' : 'span', {
          type: routine ? 'button' : null, tabindex: routine ? '-1' : null,
          class: 'ev rec ' + (routine ? rc(routine) : 'task') + (C.countsAsDone(r) || (!routine && C.finished(r)) ? '' : ' short'),
          style: 'top:' + top + 'px;height:' + Math.max(7, hh - 1) + 'px', title: label,
          'aria-label': routine ? label + ', 루틴 자세히 보기' : null,
          onclick: routine ? () => openRoutine(routine.id) : null
        }, hh >= 14 ? evLabel(r.name, hh) : null));
      });
      // 할 차례 (오늘과 그 뒤)
      let allDay = [];
      if (k >= todayKey) {
        const p = plannedFor(d, dayBl, isOff);
        allDay = p.allDay;
        p.out.forEach((x) => {
          const top = y(x.start), hh = y(x.start + x.len) - top;
          if (hh <= 0) return;
          items.push(h('button', {
            type: 'button', tabindex: '-1', class: 'ev plan ' + rc(x.r), style: 'top:' + top + 'px;height:' + Math.max(7, hh - 1) + 'px',
            title: C.fmtHM(x.start) + ' ' + x.r.name + ' 할 차례', 'aria-label': C.DAY_NAMES[d.getDay()] + '요일 ' + C.fmtHM(x.start) + ' ' + x.r.name + ' 할 차례, 루틴 자세히 보기',
            onclick: () => openRoutine(x.r.id)
          }, hh >= 14 ? evLabel(x.r.name, hh) : null));
        });
      }
      if (allDay.length) anyAllDay = true;
      lanes.push(h('div', { class: 'wk-lane' }, allDay.map((r) => h('button', {
        type: 'button', tabindex: '-1', class: 'ev-all ' + rc(r), title: r.name + ' · 쉬는 날이면', onclick: () => openRoutine(r.id),
        'aria-label': C.DAY_NAMES[d.getDay()] + '요일 ' + r.name + ' 할 차례 (쉬는 날), 루틴 자세히 보기'
      }, r.name))));
      if (k === todayKey && L.nowMin >= ds && L.nowMin <= de) items.push(h('span', { class: 'wk-now', style: 'top:' + y(L.nowMin) + 'px', 'aria-hidden': 'true' }));
      cols.push(h('div', { class: 'wk-col' + (k === todayKey ? ' today' : ''), style: 'height:' + H + 'px;background-size:100% ' + PX + 'px' }, items));
    });
    const hours = [];
    for (let m = ds + 60; m < de; m += roomy ? 60 : 120) hours.push(h('span', { style: 'top:' + (y(m) - 7) + 'px' }, String(Math.floor(m / 60) % 24)));

    const grid = h('section', { class: 'card wk', 'aria-labelledby': 'calTitle' }, head,
      h('div', { class: 'wk-grid' },
        h('span', { 'aria-hidden': 'true' }), heads,
        anyAllDay ? [h('span', { class: 'wk-allday-h', 'aria-hidden': 'true' }, '종일'), ...lanes] : null,
        h('div', { class: 'wk-hours', style: 'height:' + H + 'px', 'aria-hidden': 'true' }, hours), cols));
    const legend = h('div', { class: 'legend wk-legend', 'aria-hidden': 'true' },
      h('span', { class: 'lg-block' }, '고정 일정'), h('span', { class: 'lg-rec' }, '한 루틴(루틴 색)'),
      h('span', { class: 'lg-plan' }, '할 차례'), h('span', { class: 'lg-task' }, '다른 활동'), h('span', { class: 'lg-now' }, '지금'));
    grid.append(...[legend,
      holidays.status === 'ok' ? null : h('p', { class: 'hint' }, holidayStatusText())].filter(Boolean));
    return [grid];
  }

  function openNewBlock() { openBlocks('new'); }

  // ---------- 고정 일정 편집 창: 목록에서 골라 확인·수정, 새로 넣기 ----------
  let blocksHome = null;
  const blocksOpen = () => $('blocksDialog').open;
  function openBlocks(sel) {
    if (ui.tab !== 'calendar') switchTab('calendar');
    ui.blocksReturn = document.activeElement;
    if (!blocksHome) { blocksHome = document.createComment('block-form-home'); $('blockForm').before(blocksHome); }
    const dlg = $('blocksDialog');
    if (!dlg.open) {
      $('blocksStatus').className = 'status';
      $('blocksStatus').replaceChildren();
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    }
    selectBlock(sel || (state.blocks[0] ? sortedBlocks()[0].id : 'new'));
    const first = sel === 'new' || !state.blocks.length ? $('bName') : document.querySelector('#blocksList [aria-current="true"]');
    if (first) first.focus();
  }
  function closeBlocks() {
    const dlg = $('blocksDialog');
    if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
    afterBlocksClosed();
  }
  /* 닫은 뒤 정리: 폼을 제자리로, 초점은 연 곳으로. Esc로 닫을 때도 불리니 한 번만 */
  function afterBlocksClosed() {
    if (ui.blockSel == null) return;
    if (blocksHome) blocksHome.after($('blockForm'));
    resetBlockForm();
    ui.blockSel = null;
    renderCalendar();
    const t = ui.blocksReturn;
    if (t && document.contains(t)) t.focus(); else { const b = document.querySelector('.edit-blocks'); if (b) b.focus(); }
  }
  function sortedBlocks() {
    return state.blocks.slice().sort((a, b) => (KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind)) || C.toMin(a.start) - C.toMin(b.start));
  }
  /* 고른 일정을 폼에 채운다 ('new'면 빈 폼) */
  function selectBlock(id) {
    resetBlockForm();
    ui.blockSel = id;
    const b = id !== 'new' && findBlock(id);
    if (b) {
      ui.editBlock = b.id;
      $('bName').value = b.name;
      setBlockKind(b.kind);
      document.querySelectorAll('input[name="bDay"]').forEach((el) => { el.checked = b.days.includes(Number(el.value)); });
      $('bStart').value = b.start;
      $('bEnd').value = b.end;
      $('bSubmit').textContent = '저장';
      $('bCancel').hidden = false;
      $('bCancel').textContent = '되돌리기';
      $('bDelete').hidden = false;
    } else {
      ui.blockSel = 'new';
      $('bSubmit').textContent = '넣기';
    }
    renderBlocksDialog();
  }
  function renderBlocksDialog() {
    if (!blocksOpen()) return;
    $('blocksCount').textContent = '매주 반복되는 일정 ' + state.blocks.length + '개';
    const sel = ui.blockSel;
    const b = sel !== 'new' && findBlock(sel);
    const anchored = b ? state.routines.filter((r) => r.anchor && r.anchor.type === 'block' && r.anchor.blockId === b.id) : [];
    const head = h('div', { class: 'blocks-form-head' },
      h('h3', { id: 'blockFormH', tabindex: '-1' }, b ? q(b.name) + ' 고치기' : '새 고정 일정'),
      anchored.length ? h('span', { class: 'sub' }, '시작 신호로 쓰는 루틴: ' + anchored.map((r) => r.name).join(', ')) : null);
    const items = sortedBlocks().map((x) => h('li', null, h('button', {
      type: 'button', class: 'blk-item' + (x.id === sel ? ' on' : ''), 'aria-current': x.id === sel ? 'true' : null,
      onclick: () => { selectBlock(x.id); if (!isWide()) { const f = $('bName'); if (f) f.focus(); } else { const again = document.querySelector('#blocksList [aria-current="true"]'); if (again) again.focus(); } }
    }, h('span', { class: 'bsq ' + kindClass(x.kind), 'aria-hidden': 'true' }),
      h('span', { class: 'blk-text' }, h('b', null, x.name), h('span', { class: 'sub' }, x.kind + ' · ' + daysText(x.days) + ' ' + x.start + '–' + x.end)))));
    const form = $('blockForm');
    const formBox = h('div', { class: 'blocks-edit' }, head);
    formBox.append(form);
    const addBtn = h('button', { type: 'button', class: 'new-btn' + (sel === 'new' ? ' on' : ''), id: 'btnNewBlock', onclick: () => { selectBlock('new'); $('bName').focus(); } }, '+ 새 고정 일정');
    const ttBtn = h('div', { class: 'tt-btns' },
      h('button', { type: 'button', class: 'new-btn tt-btn', onclick: () => openTimetable('photo') }, svgIcon(ICON_IMAGE, 15), '시간표 사진으로 넣기'),
      h('button', { type: 'button', class: 'new-btn tt-btn', onclick: () => openTimetable('ics') }, svgIcon(ICON_CAL_FILE, 15), '캘린더 파일로 넣기'));
    const outBtn = state.blocks.length ? h('div', { class: 'blk-out' },
      h('button', { type: 'button', class: 'btn small', id: 'btnBlocksExport', onclick: exportBlocksIcs }, svgIcon(ICON_CAL_FILE, 14), '고정 일정을 캘린더 파일로 내보내기'),
      h('p', { class: 'hint' }, '구글 캘린더 같은 앱에 매주 반복 일정으로 넣을 수 있어요. 공휴일에 쉬는 설정은 담기지 않아요.')) : '';
    const list = h('ul', { class: 'plain blk-list' }, items);
    if (isWide()) {
      $('blocksList').replaceChildren(list, ttBtn, addBtn, outBtn);
      $('blocksFormHost').replaceChildren(formBox);
    } else {
      // 휴대폰: 고른 줄 바로 아래에 고치기 칸, 새로 넣기는 맨 아래
      const li = sel === 'new' ? null : [...list.children].find((n) => n.querySelector('[aria-current="true"]'));
      if (li) li.append(formBox);
      $('blocksList').replaceChildren(list, ttBtn, addBtn, sel === 'new' ? formBox : '', outBtn);
      $('blocksFormHost').replaceChildren();
    }
  }

  /* 캘린더 파일(.ics) 내려받기: 고정 일정·루틴 내보내기가 같이 쓴다 */
  function downloadIcs(text, name) {
    const url = URL.createObjectURL(new Blob([text], { type: 'text/calendar' }));
    const a = h('a', { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  }
  function exportBlocksIcs() {
    const res = C.buildBlocksIcs(state.blocks, new Date());
    if (!res.count) { showStatus('error', '내보낼 고정 일정이 없어요.', '요일과 시작·끝이 정해진 고정 일정만 내보낼 수 있어요.'); return; }
    try {
      const name = 'routinemaker-fixed-' + C.dayKey(new Date()) + '.ics';
      downloadIcs(res.text, name);
      showStatus('info', '고정 일정 ' + res.count + '개를 캘린더 파일로 내보냈어요.', name + ' · 캘린더 앱의 가져오기에서 이 파일을 고르면 돼요.' + (res.skipped ? ' 요일이 없는 일정 ' + res.skipped + '개는 뺐어요.' : ''));
    } catch (e) {
      showStatus('error', '파일을 만들지 못했어요.', '브라우저가 다운로드를 막고 있을 수 있어요. 다른 브라우저에서 다시 시도해 주세요.');
    }
  }

  /* 고른 날: 공휴일, 그날 고정 일정(공휴일에 쉬는 것 표시), 그날 기록 */
  function calendarDay(key, hmap, byDay) {
    const d = new Date(key + 'T00:00:00');
    const hol = hmap[key];
    const off = C.holidayOff(state.settings);
    const blocks = C.dayBlocks(state.blocks, d.getDay());
    const recs = (byDay[key] || []).slice().sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    return h('section', { class: 'card', 'aria-labelledby': 'calDayH' },
      h('h3', { id: 'calDayH' }, (d.getMonth() + 1) + '월 ' + d.getDate() + '일 ' + C.DAY_NAMES[d.getDay()] + '요일',
        hol ? h('span', { class: 'pill holiday' }, hol) : null),
      h('div', { class: 'obs' }, h('span', { class: 'label' }, '고정 일정'),
        blocks.length
          ? h('ul', { class: 'plain' }, blocks.map((b) => {
            const skip = hol && off.includes(b.kind);
            return h('li', { class: 'gap-row' + (skip ? ' past' : '') },
              h('span', null, h('span', { class: 'num' }, b.start + '–' + b.end), ' ',
                h('button', { type: 'button', class: 'name-link', onclick: () => editBlock(b.id), 'aria-label': b.name + ' ' + b.start + '–' + b.end + ', 고정 일정 고치기' }, b.name)),
              h('span', null, skip ? '공휴일이라 쉼' : b.kind));
          }))
          : h('p', { class: 'sub' }, '고정 일정이 없는 날이에요.')),
      h('div', { class: 'obs' }, h('span', { class: 'label' }, '기록'),
        recs.length
          ? h('ul', { class: 'plain' }, recs.map((r) => h('li', { class: 'gap-row' },
            h('span', null, h('span', { class: 'dot rc ' + (r.routineId && findRoutine(r.routineId) ? rc(findRoutine(r.routineId)) : 'task'), 'aria-hidden': 'true' }), ' ', h('span', { class: 'num' }, clockText(r.startedAt)), ' ',
              r.routineId && findRoutine(r.routineId) ? h('button', { type: 'button', class: 'name-link', onclick: () => openRoutine(r.routineId), 'aria-label': r.name + ', 루틴 자세히 보기' }, r.name) : r.name,
              (r.version === 'min' ? ' (최소)' : '') + (!C.finished(r) ? ' (그만둠)' : C.countsAsDone(r) ? '' : ' (최소 미만)')),
            h('span', { class: 'num' }, r.actualMin + '분'))))
          : h('p', { class: 'sub' }, '이날 기록이 없어요.')));
  }

  function bindHolidayForm() {
    // 체크하는 즉시 저장 (저장 버튼 없음)
    $('holidayForm').addEventListener('submit', (ev) => ev.preventDefault());
    $('holidayForm').addEventListener('change', () => {
      const off = [...document.querySelectorAll('input[name="sHolidayOff"]:checked')].map((el) => el.value);
      state.settings = Object.assign({}, state.settings, { holidayOff: off });
      if (commit()) showStatus('info', '공휴일 설정을 저장했어요.', off.length ? '공휴일에는 ' + off.join('·') + ' 일정을 빼고 계산해요.' : '공휴일에도 모든 고정 일정을 그대로 계산해요.');
      renderAll();
    });
  }

  /* 앱 안의 지금: 하루 끝이 자정을 넘기면 그 전까지는 전날로 본다 */
  function nowL() { return C.logical(new Date(), state.settings); }
  function shift() { return C.rolloverMin(state.settings); }
  function dayChoices() {
    const L = nowL();
    return [0, 1, 2].map((i) => {
      const d = C.addDays(L.day, -i);
      return { value: String(i), label: ['오늘', '어제', '그저께'][i] + ' (' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + C.DAY_NAMES[d.getDay()] + ')', day: d };
    });
  }
  /* 직접 입력 기록의 시각: 오늘이면 지금 끝난 것으로, 지난 날이면 그날 정오에 시작한 것으로 */
  function manualSpan(daysAgo, actual) {
    if (!daysAgo) {
      const end = new Date();
      return { startedAt: new Date(end.getTime() - actual * 60000).toISOString(), endedAt: end.toISOString() };
    }
    const start = C.atMinutes(C.addDays(nowL().day, -daysAgo), 12 * 60);
    return { startedAt: start.toISOString(), endedAt: new Date(start.getTime() + actual * 60000).toISOString() };
  }
  function clearStatus() { clearTimeout(statusTimer); const el = $('status'); el.className = 'status'; el.replaceChildren(); }

  /* 저장. 실패하면 오류 상태로 안내하고 false */
  function commit() {
    if (S.save(state)) return true;
    showStatus('error', '저장하지 못했어요.',
      '사생활 보호 모드라면 일반 창에서 열어 주세요. 저장 공간이 가득 찼을 수도 있어요. 지금 바뀐 내용은 이 창을 닫으면 사라져요.');
    return false;
  }

  // ---------- 입력 오류 ----------
  function setErr(id, msg, errId) {
    const input = $(id);
    const err = $(errId || id + 'Err');
    if (err) err.textContent = msg || '';
    if (input) {
      if (msg) input.setAttribute('aria-invalid', 'true');
      else input.removeAttribute('aria-invalid');
    }
    return msg ? id : null;
  }
  function clearErrs(root) {
    root.querySelectorAll('.err').forEach((e) => { e.textContent = ''; });
    root.querySelectorAll('[aria-invalid]').forEach((e) => e.removeAttribute('aria-invalid'));
  }
  /* 오류가 난 칸 중 화면에 보이는 첫 칸으로 초점 (아직 펼쳐지지 않은 단계의 칸은 건너뜀) */
  function focusFirst(ids) {
    const list = ids.filter(Boolean);
    if (!list.length) return false;
    const targetOf = (id) => { const el = $(id); return el.matches('input, select, textarea, button') ? el : el.querySelector('input, select, textarea'); };
    const visible = list.map(targetOf).find((t) => t && t.getClientRects().length > 0);
    const target = visible || targetOf(list[0]);
    if (target) target.focus();
    return true;
  }
  function emptyBox(title, body, action) {
    return h('div', { class: 'empty' }, h('strong', null, title), h('p', null, body), action || null);
  }

  // ---------- 탭 ----------
  function switchTab(name, focusId) {
    if (!TABS.includes(name)) name = 'today';
    ui.tab = name;
    TABS.forEach((t) => {
      const on = t === name;
      const tab = $('tab-' + t);
      tab.setAttribute('aria-selected', String(on));
      tab.tabIndex = on ? 0 : -1;
      $('panel-' + t).hidden = !on;
    });
    setHash();
    if (name === 'today') renderToday();
    if (name === 'routines') renderRoutines();
    if (name === 'calendar') renderCalendar();
    if (focusId) {
      const el = $(focusId);
      if (el) { el.focus(); el.scrollIntoView({ block: 'center' }); }
    }
  }

  function setHash() {
    const want = ui.tab === 'routines' && ui.routine ? 'routine-' + ui.routine : ui.tab;
    try { if (location.hash !== '#' + want) history.replaceState(null, '', '#' + want); } catch (e) { /* file:// 등 */ }
  }
  function routineFromHash(hash) {
    return hash.startsWith('routine-') && findRoutine(hash.slice(8)) ? hash.slice(8) : null;
  }

  function bindTabs() {
    const tabs = TABS.map((t) => $('tab-' + t));
    tabs.forEach((tab, i) => {
      tab.addEventListener('click', () => {
        if (TABS[i] === 'routines' && ui.routine) { ui.routine = null; if (ui.panel && ui.panel.where === 'routines') ui.panel = null; }
        switchTab(TABS[i]);
      });
      tab.addEventListener('keydown', (ev) => {
        let next = null;
        if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') next = (i + 1) % TABS.length;
        else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') next = (i - 1 + TABS.length) % TABS.length;
        else if (ev.key === 'Home') next = 0;
        else if (ev.key === 'End') next = TABS.length - 1;
        if (next === null) return;
        ev.preventDefault();
        switchTab(TABS[next]);
        tabs[next].focus();
      });
    });
    window.addEventListener('hashchange', () => {
      const name = location.hash.slice(1);
      const rid = routineFromHash(name);
      if (rid) { if (rid !== ui.routine || ui.tab !== 'routines') openRoutine(rid); return; }
      if (name === 'week') { switchTab('calendar'); return; }
      if (name === 'routines' && ui.routine) { ui.routine = null; if (ui.tab === 'routines') { renderRoutines(); return; } }
      if (TABS.includes(name) && name !== ui.tab) switchTab(name);
    });
  }

  // ---------- 전체 다시 그리기 ----------
  function renderAll() {
    renderCategories();
    renderActive();
    renderToday();
    renderRoutines();
    renderCalendar();
    renderReview();
    syncAnchorBlocks();
    fillSettingsForm();
    updateTaskHint();
    $('sampleBox').hidden = !!hasAnyData();
  }

  /* 카테고리: 브라우저 자동완성 목록은 칸에 글자가 차 있으면 거의 안 보이므로,
     입력칸 아래에 누를 수 있는 칩으로도 보여 준다 (자주 쓴 것 먼저, 기본 목록은 그 뒤) */
  function categoryNames() {
    const n = new Map();
    state.routines.forEach((r) => n.set(r.category, (n.get(r.category) || 0) + 1));
    state.records.forEach((r) => n.set(r.category, (n.get(r.category) || 0) + 1));
    const used = [...n.keys()].filter(Boolean).sort((a, b) => n.get(b) - n.get(a));
    const hidden = state.settings.hiddenCategories || [];
    return [...new Set([...used, ...BASE_CATEGORIES.filter((c) => !hidden.includes(c))])];
  }
  function renderCategories() {
    const names = categoryNames();
    $('categoryList').replaceChildren(...names.map((c) => h('option', { value: c })));
    [['tCatChips', 'tCategory'], ['rCatChips', 'rCategory']].forEach(([boxId, inputId]) => {
      const box = $(boxId), input = $(inputId);
      if (!box || !input) return;
      box.replaceChildren(...names.map((c) => {
        const b = h('button', { type: 'button', 'aria-pressed': 'false' }, c);
        b.dataset.cat = c;
        b.addEventListener('click', () => {
          input.value = c;
          input.dispatchEvent(new Event('input', { bubbles: true }));
        });
        return b;
      }));
      syncCatChips(inputId);
    });
    renderCategorySettings();
  }

  /* 설정 › 카테고리: 쓰임새, 이름 바꾸기(이미 있는 이름이면 합치기), 안 쓰는 기본 카테고리 숨기기 */
  function renderCategorySettings() {
    const box = $('catSetList');
    if (!box) return;
    // 이름을 고치는 중이면 다시 그리지 않는다 (적던 글자가 사라지지 않게)
    const ae = document.activeElement;
    if (ae && ae.tagName === 'INPUT' && box.contains(ae)) return;
    const usage = C.categoryUsage(state.routines, state.records);
    const hidden = state.settings.hiddenCategories || [];
    const used = Object.keys(usage).sort((a, b) => (usage[b].routines + usage[b].records) - (usage[a].routines + usage[a].records));
    const unusedBase = BASE_CATEGORIES.filter((c) => !usage[c] && !hidden.includes(c));
    const useText = (c) => usage[c] ? '기록 ' + usage[c].records + '개 · 루틴 ' + usage[c].routines + '개' : '기본 · 아직 안 씀';
    const rows = used.concat(unusedBase).map((c) => {
      const li = h('li', { class: 'cat-row' });
      const show = () => {
        li.replaceChildren(
          h('div', { class: 'cat-main' }, h('b', null, c), h('span', { class: 'sub' }, useText(c))),
          usage[c]
            ? h('button', { type: 'button', class: 'btn small', 'aria-label': q(c) + ' 이름 바꾸기', onclick: edit }, '이름 바꾸기')
            : h('button', { type: 'button', class: 'btn small ghost', 'aria-label': q(c) + ' 목록에서 숨기기', onclick: () => hideCategory(c) }, '목록에서 숨기기'));
      };
      const edit = () => {
        const id = 'catRename-' + used.indexOf(c);
        const input = h('input', { type: 'text', id, value: c, maxlength: '20', autocomplete: 'off', list: 'categoryList', 'aria-describedby': id + '-err' });
        const err = h('p', { class: 'err', id: id + '-err' });
        const save = async () => {
          const to = input.value.trim();
          const msg = !to ? '새 이름을 적어 주세요' : C.checkCategory(to);
          if (msg) { err.textContent = msg; input.setAttribute('aria-invalid', 'true'); input.focus(); return; }
          if (to === c) { renderCategorySettings(); return; }
          await applyRename(c, to);
        };
        input.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { ev.preventDefault(); save(); } if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); renderCategorySettings(); focusCatRow(c); } });
        li.replaceChildren(h('div', { class: 'cat-edit' },
          h('label', { for: id, class: 'sub' }, q(c) + '의 새 이름'), input, err,
          h('div', { class: 'row' },
            h('button', { type: 'button', class: 'btn small primary', onclick: save }, '바꾸기'),
            h('button', { type: 'button', class: 'btn small ghost', onclick: () => { renderCategorySettings(); focusCatRow(c); } }, '취소'))));
        input.focus();
        input.select();
      };
      li.dataset.cat = c;
      show();
      return li;
    });
    box.replaceChildren(...rows);
    const hid = $('catHidden');
    hid.replaceChildren(...(hidden.length ? [
      '숨긴 카테고리: ' + hidden.join(', ') + ' ',
      h('button', { type: 'button', class: 'btn small ghost', onclick: () => { state.settings = Object.assign({}, state.settings, { hiddenCategories: [] }); if (commit()) showStatus('info', '숨긴 카테고리를 다시 보이게 했어요.'); renderCategories(); } }, '다시 보이기')] : []));
  }
  function focusCatRow(c) {
    const li = [...document.querySelectorAll('#catSetList .cat-row')].find((x) => x.dataset.cat === c);
    const b = li && li.querySelector('button');
    if (b) b.focus();
  }
  function hideCategory(c) {
    const hidden = (state.settings.hiddenCategories || []).filter((x) => x !== c).concat(c);
    state.settings = Object.assign({}, state.settings, { hiddenCategories: hidden });
    if (commit()) showStatus('info', q(c) + josa(c, '을', '를') + ' 목록에서 숨겼어요.', '카테고리 칩과 자동완성에 나오지 않아요. 설정 › 카테고리에서 다시 보이게 할 수 있어요.');
    renderCategories();
    const first = document.querySelector('#catSetList button'); if (first) first.focus();
  }
  async function applyRename(from, to) {
    const usage = C.categoryUsage(state.routines, state.records);
    const merge = !!usage[to];
    if (merge) {
      const u = usage[from], v = usage[to];
      const ok = await ask(q(from) + josa(from, '을', '를') + ' ' + q(to) + '에 합칠까요?',
        q(from) + '(기록 ' + u.records + '개 · 루틴 ' + u.routines + '개)' + josa(from, '과', '와') + ' ' + q(to) + '(기록 ' + v.records + '개 · 루틴 ' + v.routines + '개)' + josa(to, '을', '를') + ' 하나로 합쳐요. 다른 활동의 예상 보정과 돌아보기의 카테고리별 배율이 합친 기록으로 다시 계산돼요. 바로 다음 안내에서 한 번 되돌릴 수 있고, 그 뒤에는 다시 나눌 수 없어요.',
        [{ label: '합치기', value: true, primary: true }, { label: '취소', value: false, ghost: true }]);
      if (!ok) return;
    }
    if (document.activeElement) document.activeElement.blur();
    const before = { routines: state.routines, records: state.records, active: state.active, settings: state.settings };
    const res = C.renameCategory(state, from, to);
    state.routines = res.routines;
    state.records = res.records;
    state.active = res.active;
    // 새 이름이 숨긴 기본 카테고리였다면 다시 보이게
    if ((state.settings.hiddenCategories || []).includes(to)) state.settings = Object.assign({}, state.settings, { hiddenCategories: state.settings.hiddenCategories.filter((x) => x !== to) });
    if (!commit()) return;
    renderAll();
    showStatus('info', q(from) + josa(from, '을', '를') + ' ' + q(to) + (merge ? '에 합쳤어요.' : ro(to) + ' 바꿨어요.'),
      '기록 ' + res.changed.records + '개 · 루틴 ' + res.changed.routines + '개가 바뀌었어요.',
      { label: '되돌리기', onclick: () => {
        Object.assign(state, before);
        if (commit()) showStatus('info', '카테고리 이름을 되돌렸어요.');
        renderAll();
        focusCatRow(from);
      } });
    focusCatRow(to);
  }
  function syncCatChips(inputId) {
    const box = $(inputId === 'tCategory' ? 'tCatChips' : 'rCatChips');
    if (!box) return;
    const v = $(inputId).value.trim();
    box.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.cat === v)));
  }

  // ========== 하는 중 ==========
  function renderActive() {
    const a = state.active;
    $('active').hidden = !a;
    clearInterval(timerTick);
    timerTick = null;
    lastAnnounced = -1;
    if (!a) {
      $('finishForm').hidden = true;
      $('abandonConfirm').hidden = true;
      $('activeButtons').hidden = false;
      return;
    }
    $('activeKind').textContent = a.kind === 'routine' ? '하는 중 · 루틴' : '하는 중 · 다른 활동';
    $('activeTitle').textContent = a.name;
    const bits = [a.category, '예상 ' + a.estimateMin + '분', clockText(a.startedAt) + ' 시작'];
    // 막대 위 최소 시간 눈금: 여기를 넘기면 한 번으로 센다
    const tick = $('progressMin');
    tick.hidden = !a.minMin;
    if (a.minMin) tick.style.left = Math.min(100, a.minMin / a.estimateMin * 100) + '%';
    // 원형 타이머의 최소 시간 점: 12시 방향에서 시계 방향으로
    const ringMin = $('ringMin');
    ringMin.style.display = a.minMin ? '' : 'none';
    if (a.minMin) {
      const ang = Math.min(1, a.minMin / a.estimateMin) * 2 * Math.PI;
      ringMin.setAttribute('cx', (125 + 108 * Math.sin(ang)).toFixed(1));
      ringMin.setAttribute('cy', (125 - 108 * Math.cos(ang)).toFixed(1));
    }
    $('shortConfirm').hidden = true;
    const delay = C.delayMinutes(a.plannedStartAt, a.startedAt);
    if (delay != null) bits.push(delay === 0 ? '제때 시작' : '예정보다 ' + delay + '분 늦게 시작');
    // 최소 시간은 링 위 점과 같은 색으로
    $('activeMeta').replaceChildren(bits.join(' · '),
      ...(a.minMin ? [' · ', h('span', { class: 'meta-min' }, h('i', { 'aria-hidden': 'true' }), '최소 ' + a.minMin + '분')] : []));
    renderStepCheck();
    $('ring').classList.toggle('petal', state.settings.timerShape === 'petal');
    stepTimer();
    timerTick = setInterval(stepTimer, 1000);
  }

  /* 단계 체크: 체크한 순간까지가 그 단계 시간. 체크를 풀면 그 단계 시간만 지운다 */
  function elapsedSec(a) { return Math.max(0, Math.floor((Date.now() - Date.parse(a.startedAt)) / 1000)); }
  function fmtClock(sec) { const m = Math.floor(sec / 60), s = sec % 60; return m + ':' + C.pad(s); }
  function currentStep(a) { return a.steps ? a.steps.findIndex((t) => t.doneSec == null) : -1; }
  function lastDoneSec(a) { return a.steps.reduce((m, t) => (t.doneSec != null && t.doneSec > m ? t.doneSec : m), 0); }
  function renderStepCheck() {
    const a = state.active, box = $('activeSteps');
    box.hidden = !(a && a.steps && a.steps.length);
    if (box.hidden) { box.replaceChildren(); return; }
    const cur = currentStep(a);
    const sorted = a.steps.map((t, i) => ({ i, s: t.doneSec })).filter((x) => x.s != null).sort((x, y) => x.s - y.s);
    const took = {};
    let prev = 0;
    sorted.forEach((x) => { took[x.i] = Math.max(1, Math.round((x.s - prev) / 60)); prev = x.s; });
    const sum = a.steps.reduce((n, t) => n + t.min, 0);
    box.replaceChildren(
      h('div', { class: 'sc-head' }, h('h3', { id: 'scH' }, '단계 체크'), h('span', { class: 'sub' }, '체크한 순간까지가 그 단계 시간이에요')),
      h('ul', { class: 'sc-list', 'aria-labelledby': 'scH' }, a.steps.map((t, i) => {
        const done = t.doneSec != null;
        return h('li', { class: 'sc-row' + (done ? ' done' : '') + (i === cur ? ' cur' : '') },
          h('button', {
            type: 'button', class: 'sc-check', 'aria-pressed': String(done), 'aria-label': q(t.name) + (done ? ' 끝냄 (누르면 체크 풀기)' : ' 끝냈어요'),
            onclick: () => toggleStep(i)
          }, done ? svgIcon('M5 12l5 5L20 7', 15) : null),
          h('span', { class: 'sc-main' }, h('span', { class: 'sc-name' }, t.name, i === cur ? h('span', { class: 'sc-now' }, '지금') : null),
            h('span', { class: 'sc-plan' }, '계획 ' + t.min + '분')),
          h('span', { class: 'sc-time num', id: i === cur ? 'scLive' : null }, done ? took[i] + '분' : i === cur ? fmtClock(elapsedSec(a) - lastDoneSec(a)) : ''));
      })),
      h('p', { class: 'sub sc-foot' }, '단계 합계는 ' + sum + '분이에요.' + (a.appMin && a.appMin !== sum ? ' 앱은 기록을 보고 ' + a.appMin + '분으로 예상했어요.' : '')));
  }
  function toggleStep(i) {
    const a = state.active;
    if (!a || !a.steps || !a.steps[i]) return;
    const t = a.steps[i];
    if (t.doneSec != null) delete t.doneSec;
    else t.doneSec = elapsedSec(a);
    commit();
    renderStepCheck();
    const btn = document.querySelectorAll('#activeSteps .sc-check')[i];
    if (btn) btn.focus();
    $('timerLive').textContent = q(t.name) + (t.doneSec != null ? ' 끝냈어요' : ' 체크를 풀었어요');
  }

  const RING_LEN = 678.6; // 2π × 108
  function stepTimer() {
    const a = state.active;
    if (!a) return;
    const ms = Math.max(0, Date.now() - Date.parse(a.startedAt));
    const total = Math.floor(ms / 1000);
    const hh = Math.floor(total / 3600), mm = Math.floor((total % 3600) / 60), ss = total % 60;
    $('timer').textContent = (hh ? hh + ':' : '') + C.pad(mm) + ':' + C.pad(ss);
    const frac = ms / (a.estimateMin * 60000);
    $('progressBar').style.width = Math.min(100, frac * 100) + '%';
    $('progress').classList.toggle('over', frac > 1);
    $('ringBar').setAttribute('stroke-dasharray', (Math.min(1, frac) * RING_LEN).toFixed(1) + ' ' + RING_LEN);
    $('ring').classList.toggle('over', frac > 1);
    // 꽃잎 시계: 꽃잎 하나 = 예상의 1/12. 다 찬 꽃잎은 진하게, 차는 중인 꽃잎은 옅게
    const filled = Math.min(12, frac * 12);
    document.querySelectorAll('#petals path').forEach((p, i) => p.setAttribute('class', i < Math.floor(filled) ? 'on' : i < filled ? 'half' : ''));
    const live = $('scLive');
    if (live) live.textContent = fmtClock(total - lastDoneSec(a));
    const pastMin = !!a.minMin && ms >= a.minMin * 60000;
    $('progress').classList.toggle('past-min', pastMin);
    const note = frac >= 1 ? '기본 시간을 채웠어요' : pastMin ? '최소 시간을 채웠어요' : '';
    const noteEl = $('activeNote');
    if (noteEl.textContent !== note) {
      noteEl.textContent = note;
      noteEl.hidden = !note;
      if (note) $('timerLive').textContent = note;
    }
    const mins = Math.floor(ms / 60000);
    if (mins !== lastAnnounced) {
      lastAnnounced = mins;
      // 화면 읽기 프로그램에는 1분 단위로만 알린다
      $('timerLive').textContent = mins === 0 ? '' : mins + '분 지났어요' + (frac > 1 ? '. 예상 시간을 넘겼어요' : '');
    }
  }

  function needsForFinish() {
    const a = state.active;
    const r = a && a.kind === 'routine' ? findRoutine(a.routineId) : null;
    const elapsed = C.diffMin(a.startedAt, new Date());
    return {
      routine: r,
      amount: !!(r && r.measure.type === 'count'),
      actual: C.looksTooLong(a.estimateMin, elapsed),
      elapsed: Math.max(1, Math.round(elapsed))
    };
  }

  /* 최소 시간보다 짧게 끝내려 하면 한 번 묻는다. 그래도 끝내면 기록은 남고 횟수·연속에는 세지 않는다 */
  function onFinishClick() {
    const a = state.active;
    if (!a) return;
    const elapsed = C.diffMin(a.startedAt, new Date());
    if (a.minMin && elapsed < a.minMin) {
      $('shortText').textContent = '아직 최소 ' + a.minMin + '분이 안 됐어요 (지금 ' + Math.max(1, Math.floor(elapsed)) + '분). ' +
        '지금 끝내면 기록은 남지만 이번 횟수와 연속에는 세지 않아요.';
      $('activeButtons').hidden = true;
      $('shortConfirm').hidden = false;
      $('btnShortNo').focus();
      return;
    }
    proceedFinish();
  }
  function proceedFinish() {
    $('shortConfirm').hidden = true;
    const need = needsForFinish();
    if (!need.amount && !need.actual) { finish({}); return; }
    clearErrs($('finishForm'));
    $('finishAmount').value = '';
    $('finishActual').value = need.actual ? String(need.elapsed) : '';
    if (need.actual) {
      $('finishActualHint').textContent = '타이머로는 ' + C.fmtDuration(need.elapsed) + '이에요. 예상(' + state.active.estimateMin +
        '분)보다 꽤 길어요. 타이머를 늦게 껐다면 실제로 걸린 시간으로 고쳐 주세요. 맞으면 그대로 저장하면 돼요.';
    }
    $('finishAmountField').hidden = !need.amount;
    $('btnSkipAmount').hidden = !need.amount;
    $('finishActualField').hidden = !need.actual;
    if (need.amount) $('finishAmountLabel').textContent = '오늘 몇 ' + need.routine.measure.unit + ' 했어요?';
    $('activeButtons').hidden = true;
    $('finishForm').hidden = false;
    $(need.amount ? 'finishAmount' : 'finishActual').focus();
  }

  function onFinishSubmit(ev, skipAmount) {
    if (ev) ev.preventDefault();
    const need = needsForFinish();
    clearErrs($('finishForm'));
    const errs = [];
    if (need.amount && !skipAmount) errs.push(setErr('finishAmount', C.checkAmount($('finishAmount').value)));
    if (need.actual) errs.push(setErr('finishActual', C.checkMinutes($('finishActual').value)));
    if (focusFirst(errs)) return;
    finish({
      amount: need.amount && !skipAmount ? Number($('finishAmount').value) : null,
      actual: need.actual ? Number($('finishActual').value) : null
    });
  }

  /* 늘 같은 분량인 루틴은 끝내면 그 분량을 한 것으로 본다 */
  function amountFor(routine, entered) {
    if (!routine) return null;
    if (routine.measure.type === 'count') return entered || null;
    if (routine.measure.type === 'fixed') return routine.measure.amount;
    return null;
  }
  /* 기록에 남길 최소 시간: 늘 같은 분량인 루틴은 분량을 끝내면 한 번이라 시간으로 세지 않는다 */
  function minFor(routine) { return routine && routine.measure.type !== 'fixed' ? routine.minMin : null; }

  function finish(opts) {
    const a = state.active;
    if (!a) return;
    const end = new Date();
    const routine = a.kind === 'routine' ? findRoutine(a.routineId) : null;
    const actual = opts.actual != null ? opts.actual : C.actualMinutes(a.startedAt, end);
    // 실제 시간을 고쳤다면 끝난 시각도 시작 + 실제 시간으로 맞춘다. 시작 시각은 그대로라 시작 지연은 유지
    const endedAt = opts.actual != null ? new Date(Date.parse(a.startedAt) + actual * 60000) : end;
    const rec = {
      id: a.id, kind: a.kind, routineId: a.routineId || null, name: a.name, category: a.category,
      version: a.version || null, estimateMin: a.estimateMin, actualMin: actual,
      amount: amountFor(routine, opts.amount),
      plannedStartAt: a.plannedStartAt || null,
      startedAt: a.startedAt, endedAt: endedAt.toISOString(), source: 'timer'
    };
    if (a.minMin) rec.minMin = a.minMin;
    if (a.appMin) rec.appMin = a.appMin;
    if (a.steps) rec.steps = stepsForRecord(a, actual * 60);
    state.records.push(rec);
    state.active = null;
    if (commit()) showStatus('info', q(rec.name) + ' 기록했어요. 실제 ' + actual + '분 걸렸어요.', recordSummary(rec, routine));
    renderAll();
    afterActiveEnds();
  }

  /* 기록에 남길 단계: 이름·예상 분, 체크했다면 단계별 실제 분 */
  function stepsForRecord(a, totalSec) {
    if (!a.steps.some((t) => t.doneSec != null)) return a.steps.map((t) => ({ name: t.name, min: t.min }));
    return C.stepActuals(a.steps, totalSec);
  }

  function recordSummary(rec, routine) {
    const bits = [];
    if (!C.countsAsDone(rec)) bits.push('최소 ' + rec.minMin + '분보다 짧아서 이번 횟수와 연속에는 세지 않았어요');
    if (routine && C.isSituation(routine)) {
      const wk = C.situationWeek(routine, sitEnv());
      bits.push(sitWeekText(wk.occ, wk.hit));
    } else if (routine) {
      const done = C.weekDone(state.records, routine.id, new Date(), shift());
      const target = weekTarget(routine);
      bits.push(done >= target ? '이번 주 목표를 채웠어요 (' + done + '일)' : '이번 주 ' + done + '/' + target);
    }
    if (routine) {
      const st = C.streak(routine, sitEnv());
      if (st.current > 0) bits.push('연속 ' + st.current + st.unit);
    }
    if (rec.amount && routine && routine.measure.type === 'count') bits.push('1' + routine.measure.unit + '당 ' + C.round1(rec.actualMin / rec.amount) + '분');
    // 최소 미만으로 끝낸 기록은 예상 비교에서 빠지므로 배율을 붙이지 않는다
    if (!routine || routine.measure.type === 'none') bits.push('예상 ' + rec.estimateMin + '분 → 실제 ' + rec.actualMin + '분' + (C.countsAsDone(rec) ? ' (' + ratioText(rec.actualMin / rec.estimateMin) + ')' : ''));
    return bits.join(' · ');
  }

  function afterActiveEnds() {
    if (ui.tab === 'today') { const t = $('todayH'); if (t) t.focus(); }
    else if (ui.tab === 'routines' && $('rdTitle')) $('rdTitle').focus();
    else $('tab-' + ui.tab).focus();
  }

  function blockedByActive(errElId) {
    const msg = '진행 중인 일을 먼저 끝내 주세요';
    if (errElId) $(errElId).textContent = msg;
    showStatus('error', msg + '.', q(state.active.name) + josa(state.active.name, '이', '가') + ' 진행 중이에요. 끝내거나 그만둔 뒤 시작할 수 있어요.');
    $('btnFinish').focus();
  }

  function bindActive() {
    $('btnFinish').addEventListener('click', onFinishClick);
    $('finishForm').addEventListener('submit', (ev) => onFinishSubmit(ev, false));
    $('btnSkipAmount').addEventListener('click', () => onFinishSubmit(null, true));
    $('btnShortNo').addEventListener('click', () => {
      $('shortConfirm').hidden = true;
      $('activeButtons').hidden = false;
      $('btnFinish').focus();
    });
    $('btnShortYes').addEventListener('click', proceedFinish);
    $('btnFinishBack').addEventListener('click', () => {
      $('finishForm').hidden = true;
      $('activeButtons').hidden = false;
      $('btnFinish').focus();
    });
    $('btnAbandon').addEventListener('click', () => {
      $('activeButtons').hidden = true;
      $('abandonConfirm').hidden = false;
      $('btnAbandonNo').focus();
    });
    $('btnAbandonNo').addEventListener('click', () => {
      $('abandonConfirm').hidden = true;
      $('activeButtons').hidden = false;
      $('btnAbandon').focus();
    });
    // 그만둔 일도 남긴다: 예상보다 길어져서 그만둔 일이 빠지면 차이가 실제보다 작아 보이니까 (횟수·비교에서는 뺌)
    $('btnAbandonYes').addEventListener('click', () => {
      const a = state.active;
      if (!a) return;
      const end = new Date();
      const actual = C.actualMinutes(a.startedAt, end);
      const rec = {
        id: a.id, kind: a.kind, routineId: a.routineId || null, name: a.name, category: a.category,
        version: a.version || null, estimateMin: a.estimateMin, actualMin: actual, amount: null,
        plannedStartAt: a.plannedStartAt || null, startedAt: a.startedAt, endedAt: end.toISOString(), source: 'timer', outcome: 'stopped'
      };
      if (a.appMin) rec.appMin = a.appMin;
      if (a.steps) rec.steps = stepsForRecord(a, actual * 60);
      state.records.push(rec);
      state.active = null;
      if (commit()) showStatus('info', q(rec.name) + ' 그만둔 일로 남겼어요.', actual + '분 하고 그만뒀어요. 횟수와 예상 비교에서는 빠져요.');
      renderAll();
      afterActiveEnds();
    });
    $('btnAbandonDiscard').addEventListener('click', () => {
      const name = state.active ? state.active.name : '';
      state.active = null;
      if (commit()) showStatus('info', q(name) + ' 기록 없이 지웠어요.');
      renderAll();
      afterActiveEnds();
    });
  }

  // ========== 오늘 ==========
  function routineInfo(r, L, gaps, ctx) {
    const now = new Date();
    const done = C.weekDone(state.records, r.id, now, L.shift);
    const doneToday = C.doneOn(state.records, r.id, L.day, L.shift);
    const anchor = anchorFor(r, L, ctx);
    const cal = routineCal(r);
    const predBase = C.predict(r.baseMin, cal);   // 앱 예상: 기록으로 보정한 기본 시간
    const predMin = r.minMin;                      // 최소 시간은 "이만큼은 하자"는 기준선이라 보정하지 않는다
    const pick = C.pickGap(gaps, anchor.today ? anchor.plannedMin : null, L.nowMin, state.settings.bufferMin);
    // 시작 신호가 이미 지났으면 몇 분 지났는지 (시작 지연이 지금 흐르는 중)
    const since = anchor.today && anchor.plannedMin != null && anchor.plannedMin <= L.nowMin && L.nowMin - anchor.plannedMin <= C.MAX_DELAY
      ? L.nowMin - anchor.plannedMin : null;
    const st = C.streak(r, sitEnv(now));
    const base = {
      r, doneToday, anchor, cal, predBase, predMin, pick, since, streak: st,
      // 직전 기회를 놓쳐서 지금 기회까지 놓치면 연속이 끊기는 상태 (놓쳤다는 말 대신 "이어져요"로 안내)
      missed: st.atRisk,
      fit: pick ? C.fit(predBase, predMin, pick.avail) : 'nogap'
    };
    if (C.isSituation(r)) {
      // 상황 루틴: 이번 주 목표 = 상황이 생긴 날 수, 오늘 할 일 = 오늘 상황이 생겼고 아직 안 했을 때
      const env = sitEnv(now);
      const wk = C.situationWeek(r, env);
      return Object.assign(base, {
        situation: true, done: wk.hit, target: wk.occ, tight: null,
        todo: !!anchor.today && !doneToday
      });
    }
    return Object.assign(base, {
      situation: false, done, target: weekTarget(r),
      tight: C.scheduleOf(r) === 'weekly' ? C.weekTight(r, done, doneToday, now, L.shift) : null,
      // 요일 루틴: 오늘이 그 요일이고 아직 안 했으면 / 주 N회: 이번 주 횟수를 아직 못 채웠으면
      todo: !doneToday && (C.scheduleOf(r) === 'days' ? r.days.includes(L.weekday) : done < r.perWeek)
    });
  }
  /* 루틴의 보정 배율: 기본·최소 시간을 바꿨다면 그 뒤 기록만 본다 */
  function routineCal(r) {
    return C.calibration(state.records, { routineId: r.id, category: r.category, since: C.lastChange(r) });
  }
  /* 판단이 내 기본 시간과 앱 예상에서 갈릴 때만 근거를 붙인다 (숫자는 판단의 이유로만) */
  function fitReason(info, avail) {
    if (!info.cal || info.predBase <= info.r.baseMin || avail == null) return '';
    if (avail >= info.r.baseMin && avail < info.predBase) return '기록상 보통 ' + info.predBase + '분이라 빠듯해요';
    return '';
  }

  function weekText(info) {
    return info.situation ? sitWeekText(info.target, info.done) : '이번 주 ' + info.done + '/' + info.target;
  }

  /* 오늘 화면: 위에서부터 시간 막대 → 지금 → 다른 활동 기록하기 → 남은 루틴 → 고정 일정 */
  function renderToday() {
    const box = $('todayDyn');
    const L = nowL();
    const ctx = dayContext(L);
    const s = state.settings;
    const gaps = C.computeGaps(ctx.blocks, L.weekday, s, L.nowMin);
    const todays = C.dayBlocks(ctx.blocks, L.weekday);
    const infos = state.routines.map((r) => routineInfo(r, L, gaps, ctx));
    const skipped = ctx.holiday ? C.dayBlocks(state.blocks, L.weekday).filter((b) => ctx.off.includes(b.kind)) : [];
    ui.lastMinute = L.nowMin;

    const nodes = [];
    const freeLeft = gaps.reduce((sum, g) => sum + g.remaining, 0);
    nodes.push(h('div', { class: 'today-head' },
      h('div', { class: 'day-head' },
        h('p', { class: 'day-date' }, (L.day.getMonth() + 1) + '월 ' + L.day.getDate() + '일 ' + C.DAY_NAMES[L.weekday] + '요일' +
          (L.nowMin >= 1440 ? ' 밤' : ''),
          ctx.holiday ? h('span', { class: 'pill holiday' }, ctx.holiday) : null),
        h('h2', { id: 'todayH', tabindex: '-1', class: 'free-h' }, '오늘 남은 빈 시간',
          h('span', { class: 'free-big' }, freeLeft ? C.fmtDuration(freeLeft) : '없어요')),
        skipped.length ? h('p', { class: 'sub' }, '공휴일이라 ' + skipped.map((b) => q(b.name)).join(', ') + josa(skipped[skipped.length - 1].name, '은', '는') + ' 빼고 계산했어요.') : null),
      reviewBanner()));

    if (!state.blocks.length) {
      nodes.push(emptyBox('아직 고정 일정이 없어요.',
        '수업·통학·알바처럼 매주 같은 시간에 하는 일부터 넣어 보세요. 그걸 빼고 남는 시간이 빈 시간이 돼요.',
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn primary', onclick: openNewBlock }, '고정 일정 넣기'),
          h('button', { type: 'button', class: 'btn', onclick: () => openTimetable('photo') }, '시간표 사진으로 넣기'),
          hasAnyData() ? null : h('a', { class: 'btn ghost', href: 'intro.html' }, '처음이라면 앱 소개 보기'))));
    } else {
      nodes.push(dayCard(todays, gaps, L.nowMin, infos));
    }

    let shownId = null;
    const mainCol = [];
    if (!state.active && (state.blocks.length || state.routines.length)) {
      const now = nowCard(L, gaps, todays, infos);
      shownId = now.shownId;
      mainCol.push(now.node);
    }
    mainCol.push(h('button', { type: 'button', class: 'other-btn', id: 'btnOther', onclick: openOtherDialog }, '+ 다른 활동 기록하기'));
    const sit = situationButtons(L);
    if (sit) mainCol.push(sit);
    mainCol.push(todayRoutines(infos, shownId));
    nodes.push(h('div', { class: 'cols today-cols' },
      h('div', { class: 'col-main' }, mainCol),
      h('aside', { class: 'col-side', 'aria-label': '이번 주' }, weekSummary())));
    box.replaceChildren(...nodes);
    renderSideSit();
    updateTaskHint();
  }

  /* 데스크톱 오늘 오른쪽: 루틴별 이번 주 (월→일 작은 막대) */
  function weekSummary() {
    if (!state.routines.length) return null;
    return h('section', { class: 'card week-sum', 'aria-labelledby': 'weekSumH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'weekSumH' }, '이번 주'), h('span', { class: 'sub' }, '월 → 일')),
      h('ul', { class: 'plain' }, state.routines.map((r) => {
        let txt;
        if (C.isSituation(r)) { const wk = C.situationWeek(r, sitEnv()); txt = wk.occ ? wk.occ + '번 중 ' + wk.hit + '번' : '상황 없음'; }
        else txt = C.weekDone(state.records, r.id, new Date(), shift()) + '/' + weekTarget(r);
        return h('li', { class: 'ws-row ' + rc(r) },
          h('span', { class: 'rc-dot', 'aria-hidden': 'true' }),
          h('span', { class: 'ws-main' }, h('button', { type: 'button', class: 'name-link', onclick: () => openRoutine(r.id) }, r.name), weekStrip(r)),
          h('span', { class: 'sub' }, txt));
      })));
  }
  /* 데스크톱 왼쪽 메뉴의 상황 버튼 (오늘 탭과 같은 동작) */
  function renderSideSit() {
    const box = $('sideSit');
    if (!box) return;
    const row = sitRow(nowL());
    if (!row) { box.replaceChildren(); return; }
    box.replaceChildren(h('p', { class: 'side-h' }, '지금 이런 상황이에요'), row);
  }

  /* 내가 알려 주는 상황: 상황 루틴에 쓴 상황마다 버튼. 누르면 그 시각이 상황이 생긴 시각이 된다 */
  function situationLabels() {
    return [...new Set(state.routines.filter((r) => r.anchor && r.anchor.type === 'situation').map((r) => r.anchor.label))];
  }
  function todayEvents(label, L) {
    const key = C.dayKey(L.day);
    return (state.events || []).filter((ev) => ev.label === label && C.logicalKey(ev.at, L.shift) === key);
  }
  /* 상황이 많아져도 버튼은 몇 개만: 오늘 누른 상황 + 아직 할 루틴이 남은 상황 중 이 시간대에 자주 누른 순으로 SIT_MAX개까지.
   * 나머지(연결된 루틴을 오늘 다 한 상황 포함)는 '상황 더보기' 창에서 */
  const SIT_MAX = 3;
  function situationState(L) {
    const labels = situationLabels();
    const order = C.rankSituations(labels, state.events || [], new Date());
    const items = order.map((label) => {
      const evs = todayEvents(label, L);
      const linked = state.routines.filter((r) => r.anchor && r.anchor.type === 'situation' && r.anchor.label === label);
      const allDone = linked.length > 0 && linked.every((r) => C.doneOn(state.records, r.id, L.day, L.shift));
      return { label, evs, on: evs.length > 0, allDone, linked };
    });
    const pressed = items.filter((i) => i.on);
    const rest = items.filter((i) => !i.on && !i.allDone);
    const shown = pressed.concat(rest.slice(0, Math.max(0, SIT_MAX - pressed.length)));
    return { items, shown, more: items.length - shown.length };
  }
  function sitBtn(it) {
    const last = it.on ? clockText(it.evs[it.evs.length - 1].at) : null;
    return h('button', {
      type: 'button', class: 'sit-btn', 'data-label': it.label, 'aria-pressed': String(it.on),
      'aria-label': q(it.label) + (it.on ? ', 오늘 ' + last + '에 표시함. 누르면 취소' : ' 상황 표시'),
      onclick: () => toggleSituation(it.label)
    }, it.label, it.on ? h('span', { class: 'sit-time num' }, ' ' + last) : null);
  }
  function sitRow(L) {
    const st = situationState(L);
    if (!st.items.length) return null;
    return h('div', { class: 'sit-btns' }, st.shown.map(sitBtn),
      st.more ? h('button', { type: 'button', class: 'sit-btn sit-more', onclick: (ev) => openSitDialog(ev.currentTarget) }, '상황 더보기 (' + st.more + ')') : null);
  }
  function renderSitDialog() {
    const st = situationState(nowL());
    $('sitBody').replaceChildren(
      h('p', { class: 'sub' }, '그 상황이 되면 눌러 주세요. 연결된 루틴이 오늘 할 일로 올라와요.'),
      h('ul', { class: 'sit-list' }, st.items.map((it) => h('li', null, sitBtn(it),
        h('span', { class: 'sub' }, it.linked.map((r) => r.name).join(', ') + (it.allDone && !it.on ? ' · 오늘 다 했어요' : ''))))));
  }
  function openSitDialog(from) {
    ui.sitReturn = from;
    renderSitDialog();
    const d = $('sitDialog');
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  function closeSitDialog() { const d = $('sitDialog'); if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); } }
  function situationButtons(L) {
    const row = sitRow(L);
    if (!row) return null;
    return h('section', { class: 'section sit-sec', 'aria-labelledby': 'sitH' },
      h('h3', { id: 'sitH', class: 'muted-h' }, '지금 이런 상황이에요'), row);
  }
  function toggleSituation(label) {
    const L = nowL();
    const evs = todayEvents(label, L);
    if (evs.length) {
      state.events = state.events.filter((ev) => !evs.includes(ev));
      if (commit()) showStatus('info', q(label) + ' 표시를 취소했어요.');
    } else {
      state.events = (state.events || []).concat({ id: uid('e'), label, at: new Date().toISOString() });
      const linked = state.routines.filter((r) => r.anchor && r.anchor.type === 'situation' && r.anchor.label === label).map((r) => r.name);
      if (commit()) showStatus('info', q(label) + ' 상황이에요.', '연결된 루틴: ' + linked.join(', ') + '. 지금부터 시작까지 걸린 시간을 재요.');
    }
    const ae = document.activeElement;
    const inDialog = ae && ae.closest('#sitDialog');
    const from = inDialog ? (ui.sitReturn && ui.sitReturn.closest('#sideSit') ? '#sideSit' : '#todayDyn') : ae && ae.closest('#sideSit') ? '#sideSit' : '#todayDyn';
    if (inDialog) { ui.sitReturn = null; closeSitDialog(); }
    renderToday();
    const btns = [...document.querySelectorAll(from + ' .sit-btn')];
    const again = btns.find((b) => b.dataset.label === label) || btns.find((b) => b.classList.contains('sit-more'));
    if (again) again.focus();
  }

  /* 다른 활동(반복하지 않는 일) 기록하기: 입력칸을 화면 위 창으로 */
  function taskStepsOpts() {
    return {
      estId: 'tEstimate', routineId: null, category: () => $('tCategory').value.trim() || '기타', label: () => $('tCategory').value.trim() || '기타',
      name: () => $('tName').value.trim(), nameId: 'tName'
    };
  }
  function openOtherDialog() {
    const from = document.activeElement;
    openEditDialog('taskForm', '다른 활동 기록하기', () => (state.active ? $('activeTitle') : from && document.contains(from) ? from : $('btnOther')), null);
    renderStepsBox('tSteps', 'task', taskStepsOpts());
    updateTaskHint();
  }

  const FIT_LONG = { fits: '남은 시간 안에 끝나요', min: '최소 시간만큼은 할 수 있어요', tight: '시간이 모자라요', nogap: '오늘 남은 빈 시간이 없어요' };
  const FIT_SHORT = { fits: '시간 충분', min: '최소만 가능', tight: '시간 부족', nogap: '빈 시간 없음' };

  /* 지금: 크림색 한 줄. 빈 시간이면 남은 시간에 끝낼 수 있는 루틴 하나와 시작 버튼 */
  function nowCard(L, gaps, todays, infos) {
    const s = state.settings;
    const ds = C.toMin(s.dayStart), de = C.dayEndMin(s);
    const card = h('section', { class: 'now-block', 'aria-labelledby': 'nowH' });
    const head = (text) => h('p', { id: 'nowH', class: 'now-head' }, text);
    if (L.nowMin < ds) { card.append(head('지금 · 하루 시작 전이에요 (' + s.dayStart + '부터)')); return { node: card, shownId: null }; }
    if (L.nowMin >= de) { card.append(head('지금 · 오늘 활동 시간이 끝났어요')); return { node: card, shownId: null }; }

    const inBlock = todays.find((b) => C.toMin(b.start) <= L.nowMin && L.nowMin < C.toMin(b.end));
    if (inBlock) {
      const next = infos.filter((i) => i.todo && i.anchor.type === 'block' && i.anchor.today && i.anchor.block.id === inBlock.id);
      card.append(head('지금 · ' + q(inBlock.name) + ' 시간, ' + inBlock.end + '에 끝나요'));
      if (next.length) card.append(h('p', { class: 'sub' }, '끝나면 → ' + next.map((i) => i.r.name).join(', ')));
      return { node: card, shownId: null };
    }
    const gap = gaps.find((g) => g.state === 'now');
    if (!gap) { card.append(head('지금 · 고정 일정 사이 이동 시간이에요')); return { node: card, shownId: null }; }

    card.append(head('지금 · 빈 시간, ' + C.fmtHM(gap.end) + '까지 ' + C.fmtDuration(gap.remaining)));
    if (!state.routines.length) return { node: card, shownId: null };
    const pick = infos.filter((i) => i.todo && i.predMin <= gap.remaining)
      .map((i) => Object.assign({}, i, { nowFit: i.predBase <= gap.remaining ? 'fits' : 'min' }))
      .sort((a, b) => (b.missed - a.missed) || ((b.since != null) - (a.since != null)) || (a.nowFit === 'fits' ? -1 : 1) - (b.nowFit === 'fits' ? -1 : 1))[0];
    if (!pick) {
      card.append(h('p', { class: 'sub' }, '남은 시간에 끝낼 수 있는 루틴이 없어요. 다른 활동을 기록해도 좋아요.'));
      return { node: card, shownId: null };
    }
    const r = pick.r;
    card.id = 'ti-' + r.id;
    card.append(
      h('div', { class: 'now-row' },
        h('span', { class: 'dot rc ' + rc(r), 'aria-hidden': 'true' }),
        h('div', { class: 'now-main' },
          h('button', { type: 'button', class: 'now-name name-link', onclick: () => openRoutine(r.id), 'aria-label': q(r.name) + ' 자세히 보기' }, r.name),
          h('span', { class: 'sr-only' }, '기본 ' + r.baseMin + '분 · 최소 ' + r.minMin + '분' + (pick.since != null ? ' · ' + sinceText(pick) : '') + (pick.streak.current ? ' · ' + streakText(pick.streak) : '')),
          h('span', { class: 'rtags', 'aria-hidden': 'true' }, kindTag(r, pick.since != null ? sinceText(pick) : anchorShort(r, pick.anchor)),
            rtag(ICON_TIMER, r.baseMin + '분 · 최소 ' + r.minMin + '분'), streakPill(r, pick.streak))),
        h('button', { type: 'button', class: 'btn primary start-btn', onclick: () => onStartRoutine(r) }, '시작')),
      h('div', { class: 'now-foot' },
        h('span', { class: 'fit-chip ' + pick.nowFit }, FIT_LONG[pick.nowFit]),
        fitReason(pick, gap.remaining) ? h('span', { class: 'now-reason' }, fitReason(pick, gap.remaining)) : null));
    if (ui.panel && ui.panel.routineId === r.id && ui.panel.where === 'today') card.append(routinePanel(r));
    return { node: card, shownId: r.id };
  }

  function sinceText(info) {
    const a = info.anchor;
    if (a.type === 'block') return q(a.block.name) + ' 끝난 지 ' + info.since + '분';
    if (a.type === 'time') return a.time + '부터 ' + info.since + '분';
    return anchorLabel(info.r) + (a.type === 'situation' ? '부터 ' : '난 지 ') + info.since + '분';
  }

  /* 오늘의 시간: 고정 일정은 회색, 빈 시간은 민트, 루틴 시작 신호는 청록 점, 지금은 세로선 */
  function dayCard(todays, gaps, nowMin, infos) {
    const s = state.settings;
    const ds = C.toMin(s.dayStart), de = C.dayEndMin(s), total = de - ds;
    const pct = (m) => (Math.min(Math.max(m, ds), de) - ds) / total * 100;
    const pos = (a, b) => 'left:' + pct(a) + '%;width:' + Math.max(0, pct(b) - pct(a)) + '%';
    const bar = h('div', { class: 'timeline' });
    // 한 시간마다 줄기에 작은 눈금, 아래 숫자가 붙는 시각은 조금 길게
    const labelStep = total > 12 * 60 ? 240 : 120;
    for (let t = Math.ceil(ds / 60) * 60; t <= de; t += 60) {
      if (t === ds || t === de) continue;
      bar.append(h('span', { class: 'tl-hour' + (t % labelStep === 0 ? ' major' : ''), style: 'left:' + pct(t) + '%' }));
    }
    gaps.forEach((g) => bar.append(h('span', { class: 'tl-gap' + (g.state === 'past' ? ' past' : ''), style: pos(g.start, g.end) })));
    todays.forEach((b) => bar.append(h('span', {
      class: 'tl-block' + (C.toMin(b.end) <= nowMin ? ' past' : ''), style: pos(C.toMin(b.start), C.toMin(b.end))
    }, h('span', { class: 'tl-label' }, b.name))));
    // 오늘 한 루틴: 실제로 한 시간만큼 루틴 색으로
    const L = nowL();
    const doneRecs = state.records.filter((x) => x.routineId && findRoutine(x.routineId) && C.logicalKey(x.startedAt, L.shift) === C.dayKey(L.day));
    doneRecs.forEach((x) => {
      const st = Math.round((Date.parse(x.startedAt) - L.day.getTime()) / 60000);
      bar.append(h('span', { class: 'tl-rec ' + rc(findRoutine(x.routineId)), style: pos(st, st + x.actualMin), title: x.name + ' · ' + clockText(x.startedAt) + ' · ' + x.actualMin + '분' }));
    });
    // 시각 루틴(목록용): 그 시각부터 걸리는 시간
    const timed = infos.filter((i) => i.todo && i.anchor.type === 'time' && i.anchor.today && i.anchor.plannedMin < de);
    // 할 차례 루틴은 모두 줄기에 수직으로 선 루틴 색 잎. 바로 앞 잎과 가까우면 줄기 아래쪽으로
    const marks = infos.filter((i) => i.todo && i.anchor.today && i.anchor.plannedMin != null && i.anchor.plannedMin >= ds && i.anchor.plannedMin <= de)
      .sort((a, b) => a.anchor.plannedMin - b.anchor.plannedMin);
    let lastUp = -Infinity;
    const leaves = marks.map((i) => {
      const p = pct(i.anchor.plannedMin);
      const down = p - lastUp < 10; // 이름표가 겹치지 않을 만큼
      if (!down) lastUp = p;
      return h('span', { class: 'tl-mark ' + rc(i.r) + (down ? ' down' : ''), style: 'left:' + p + '%', title: i.r.name + ' · ' + C.fmtHM(i.anchor.plannedMin) },
        h('span', { class: 'tl-label' }, i.r.name));
    });
    const track = h('div', { class: 'tl-track', 'aria-hidden': 'true' },
      leaves,
      bar,
      nowMin >= ds && nowMin <= de ? h('span', { class: 'tl-now', style: 'left:' + pct(nowMin) + '%' }) : null);

    const step = total > 12 * 60 ? 240 : 120;
    const ticks = [];
    for (let t = Math.ceil(ds / step) * step; t <= de; t += step) ticks.push(t);
    const left = gaps.reduce((sum, g) => sum + g.remaining, 0);

    // 화면 읽기 프로그램과 자세히 보고 싶은 사람을 위한 글 목록 (접어 둠)
    const rows = todays.map((b) => ({ start: C.toMin(b.start), block: b }))
      .concat(gaps.map((g) => ({ start: g.start, gap: g })))
      .concat(timed.map((i) => ({ start: i.anchor.plannedMin, plan: i })))
      .sort((x, y) => x.start - y.start);
    const list = h('details', { class: 'tl-details' },
      h('summary', null, '일정·빈 시간 목록'),
      h('ul', { class: 'plain' }, rows.map((row) => {
        if (row.plan) {
          const i = row.plan;
          return h('li', null, h('div', { class: 'gap-row' },
            h('span', null, h('span', { class: 'num' }, C.fmtHM(i.anchor.plannedMin) + '–' + C.fmtHM(i.anchor.plannedMin + i.predBase)), ' ' + i.r.name), h('span', null, '시각 루틴 · 할 차례')));
        }
        if (row.block) {
          const b = row.block;
          return h('li', null, h('div', { class: 'gap-row past' },
            h('span', null, h('span', { class: 'num' }, b.start + '–' + b.end), ' ' + b.name), h('span', null, '고정 · ' + b.kind)));
        }
        const g = row.gap;
        const label = g.state === 'past' ? '지남' : g.state === 'now' ? '지금 · ' + C.fmtDuration(g.remaining) + ' 남음' : C.fmtDuration(g.len);
        return h('li', null, h('div', { class: 'gap-row' + (g.state === 'past' ? ' past' : '') },
          h('span', { class: 'when' }, h('span', { class: 'num' }, C.fmtHM(g.start) + '–' + C.fmtHM(g.end)), ' 빈 시간'), h('span', null, label)));
      })));

    return h('section', { class: 'card day-card', 'aria-labelledby': 'dayCardH' },
      h('div', { class: 'section-head' },
        h('h3', { id: 'dayCardH' }, '오늘의 시간'),
        h('span', { class: 'sub' }, gaps.length ? '빈 시간 ' + C.fmtDuration(left) + ' 남음' : '15분 넘는 빈 시간이 없어요')),
      track,
      h('div', { class: 'tl-ticks', 'aria-hidden': 'true' }, ticks.map((t) => h('span', { style: 'left:' + pct(t) + '%' }, (Math.floor(t / 60) % 24) + '시'))),
      h('div', { class: 'legend', 'aria-hidden': 'true' },
        h('span', { class: 'lg-block' }, '고정 일정'), h('span', { class: 'lg-gap' }, '빈 시간'),
        doneRecs.length ? h('span', { class: 'lg-rec' }, '한 루틴') : null,
        marks.length ? h('span', { class: 'lg-mark' }, '할 차례 루틴 (루틴 색)') : null, h('span', { class: 'lg-now' }, '지금')),
      list);
  }

  /* 오늘 남은 루틴: 한 줄씩. 이름을 누르면 루틴 상세 */
  function todayRoutines(infos, shownId) {
    const sec = h('section', { class: 'section', 'aria-labelledby': 'todayRoutinesH' },
      h('h3', { id: 'todayRoutinesH' }, '오늘 남은 루틴'));
    if (!state.routines.length) {
      sec.append(emptyBox('루틴이 없어요.',
        '주 1회처럼 작게 하나 만들어 보세요. 시작 신호와 이만큼은 하자는 최소 시간을 함께 정해요.',
        h('button', { type: 'button', class: 'btn', onclick: openNewRoutine }, '루틴 만들기')));
      return sec;
    }
    const todo = infos.filter((i) => i.todo && i.r.id !== shownId).sort((a, b) =>
      (b.missed - a.missed) || (!!b.tight - !!a.tight) ||
      ((a.anchor.today ? a.anchor.plannedMin : 9999) - (b.anchor.today ? b.anchor.plannedMin : 9999)) ||
      a.r.name.localeCompare(b.r.name));
    if (todo.length) sec.append(h('ul', { class: 'rlist', role: 'list' }, todo.map(todayItem)));
    else if (!shownId) sec.append(h('p', { class: 'all-done' }, '오늘은 모든 루틴을 완수했어요!'));
    else sec.append(h('p', { class: 'sub' }, '지금 루틴 말고는 오늘 남은 루틴이 없어요.'));
    return sec;
  }

  function anchorShort(r, anchor) {
    if (anchor.type === 'block' && !anchor.today) return '오늘은 ' + (anchor.holiday ? '공휴일이라 ' : '') + q(anchor.block.name) + ' 없는 날';
    if (anchor.type === 'block') return q(anchor.block.name) + ' 끝나면';
    if (anchor.type === 'time') return anchor.time + '부터';
    if (anchor.type === 'routine') return anchorPhrase(r) + (anchor.plannedMin != null ? ' (' + C.fmtHM(anchor.plannedMin) + ' 끝냄)' : '');
    if (anchor.type === 'situation') return q(anchor.label) + (anchor.plannedMin != null ? ' ' + C.fmtHM(anchor.plannedMin) : '');
    if (anchor.type === 'dayoff') return '쉬는 날';
    return '아무 때나';
  }

  function fitLine(info) {
    if (info.fit === 'nogap') return h('p', { class: 'fit-line' }, h('span', { class: 'fit-chip nogap' }, FIT_LONG.nogap));
    const g = info.pick.gap;
    return h('p', { class: 'fit-line' },
      h('span', { class: 'fit-chip ' + info.fit }, FIT_LONG[info.fit]),
      h('span', null, (info.pick.anchored ? '시작 신호 다음 빈 시간 ' : '남은 가장 큰 빈 시간 ') + C.fmtHM(g.start) + '–' + C.fmtHM(g.end) +
        ' · 쓸 수 있는 시간 ' + C.fmtDuration(info.pick.avail)));
  }

  function todayItem(info) {
    const r = info.r;
    const notes = [];
    // 연속은 카드의 배지로 보이므로, 놓치기 직전에는 최소 시간만 짚어 준다
    if (info.missed) notes.push('최소 ' + r.minMin + '분만 해도 완료예요');
    if (info.tight) notes.push('이번 주 ' + info.tight.left + '번 남았는데 ' + info.tight.daysLeft + '일 남았어요');
    if (info.since != null) notes.push(sinceText(info));
    const reason = info.pick ? fitReason(info, info.pick.avail) : '';
    if (reason) notes.push(reason);
    const li = h('li', { class: 'rrow' + (info.missed || info.tight ? ' flagged' : ''), id: 'ti-' + r.id },
      h('div', { class: 'rrow-line' },
        h('span', { class: 'dot rc ' + rc(r), 'aria-hidden': 'true' }),
        h('div', { class: 'rrow-main' },
          h('h4', { class: 'rrow-name' }, h('button', { type: 'button', class: 'name-link', onclick: () => openRoutine(r.id), 'aria-label': q(r.name) + ' 자세히 보기' }, r.name)),
          h('span', { class: 'sr-only' }, anchorShort(r, info.anchor) + ' · 기본 ' + r.baseMin + '분 · ' + weekText(info) + (info.streak.current ? ' · ' + streakText(info.streak) : '')),
          h('span', { class: 'rtags', 'aria-hidden': 'true' }, kindTag(r, anchorShort(r, info.anchor)), rtag(ICON_TIMER, r.baseMin + '분'),
            h('span', { class: 'rtag plain' }, weekText(info)), streakPill(r, info.streak)),
          notes.length ? h('span', { class: 'rrow-note' }, notes.join(' · ')) : null),
        h('span', { class: 'fit-word ' + info.fit }, FIT_SHORT[info.fit]),
        h('button', { type: 'button', class: 'btn small outline', onclick: () => onStartRoutine(r), 'aria-label': q(r.name) + ' 시작' }, '시작')));
    if (ui.panel && ui.panel.routineId === r.id && ui.panel.where === 'today') li.append(routinePanel(r));
    return li;
  }

  function openPanel(routineId, mode) {
    resetSteps('panel');
    ui.panel = { routineId, mode, where: ui.tab === 'routines' ? 'routines' : 'today' };
    renderToday();
    renderRoutines();
    const first = [...document.querySelectorAll('.panel input, .panel select')].find((el) => el.getClientRects().length > 0);
    if (first) first.focus();
  }
  function closePanel(routineId) {
    const where = ui.panel && ui.panel.where;
    ui.panel = null;
    resetSteps('panel');
    renderToday();
    renderRoutines();
    if (where === 'routines') { const b = $('rdStart') || $('rdTitle'); if (b) b.focus(); return; }
    const item = $('ti-' + routineId);
    const btn = item && item.querySelector('button.btn');
    if (btn) btn.focus();
  }

  function routinePanel(r) {
    const p = ui.panel;
    const manual = p.mode === 'manual';
    const form = h('form', { class: 'panel', novalidate: true });
    const fields = [];
    if (manual) {
      fields.push(h('div', { class: 'field' },
        h('label', { for: 'pDay' }, '언제 했나요?'),
        h('select', { id: 'pDay' }, dayChoices().map((c) => h('option', { value: c.value }, c.label)))));
      fields.push(h('div', { class: 'field' },
        h('label', { for: 'pAct' }, '실제로 걸린 시간 (분)'),
        h('input', { id: 'pAct', inputmode: 'numeric', autocomplete: 'off', 'aria-describedby': 'pActErr' }),
        h('p', { class: 'err', id: 'pActErr' })));
    }
    if (r.measure.type === 'none') {
      fields.push(h('div', { class: 'field' },
        h('label', { for: 'pEst' }, '오늘 예상 시간 (분)'),
        h('input', { id: 'pEst', inputmode: 'numeric', autocomplete: 'off', value: String(r.baseMin), 'aria-describedby': 'pEstHint pEstErr' }),
        h('p', { class: 'hint', id: 'pEstHint' }, '셀 수 없는 일이라 그날 내용을 보고 예상을 적어요. 예상과 실제의 차이로 변화를 봐요.'),
        h('p', { class: 'err', id: 'pEstErr' })));
      fields.push(stepsBox('panel', { estId: 'pEst', routineId: r.id, category: () => r.category, label: () => r.name, name: () => r.name, nameId: null, resetEst: String(r.baseMin) }));
    }
    if (manual && r.measure.type === 'count') {
      fields.push(h('div', { class: 'field' },
        h('label', { for: 'pAmt' }, '몇 ' + r.measure.unit + ' 했어요? (모르면 비워 두세요)'),
        h('input', { id: 'pAmt', inputmode: 'numeric', autocomplete: 'off', 'aria-describedby': 'pAmtErr' }),
        h('p', { class: 'err', id: 'pAmtErr' })));
    }
    form.append(...fields, h('div', { class: 'row' },
      h('button', { type: 'submit', class: 'btn primary' }, manual ? '기록 저장' : '타이머 시작'),
      h('button', { type: 'button', class: 'btn ghost', onclick: () => closePanel(r.id) }, '취소')));

    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      clearErrs(form);
      const errs = [];
      const steps = $('pEst') ? readSteps('panel') : null;
      if (steps === false) return;
      if (steps === null && $('pEst')) syncStepsEstimate('panel', 'pEst');
      if (manual) errs.push(setErr('pAct', C.checkMinutes($('pAct').value)));
      if ($('pEst')) errs.push(setErr('pEst', C.checkMinutes($('pEst').value)));
      if ($('pAmt') && $('pAmt').value.trim() !== '') errs.push(setErr('pAmt', C.checkAmount($('pAmt').value)));
      if (focusFirst(errs)) return;
      const estimate = $('pEst') ? Number($('pEst').value) : r.baseMin;
      if (manual) saveManualRoutine(r, Number($('pAct').value), $('pAmt') && $('pAmt').value.trim() ? Number($('pAmt').value) : null, estimate, Number($('pDay').value), steps);
      else startRoutine(r, estimate, steps);
    });
    return form;
  }

  /* 짧게 묻는 창: choices [{ label, value, primary }] 중 고른 value (Esc·바깥 누르면 null) */
  function ask(title, text, choices) {
    return new Promise((resolve) => {
      const dlg = $('askDialog');
      const back = document.activeElement;
      $('askTitle').textContent = title;
      $('askText').textContent = text;
      let done = false;
      const end = (v) => {
        if (done) return;
        done = true;
        if (dlg.open) dlg.close();
        if (back && document.contains(back)) back.focus();
        resolve(v);
      };
      $('askButtons').replaceChildren(...choices.map((c) => h('button', { type: 'button', class: 'btn' + (c.primary ? ' primary' : c.ghost ? ' ghost' : ''), onclick: () => end(c.value) }, c.label)));
      dlg.onclose = () => end(null);
      dlg.onclick = (ev) => { if (ev.target === dlg) end(null); };
      if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
      const first = $('askButtons').querySelector('button'); if (first) first.focus();
    });
  }

  async function onStartRoutine(r) {
    if (state.active) { blockedByActive(); return; }
    // 내가 알려 주는 상황 루틴을 상황 없이 시작하면, 상황도 같이 기록할지 한 번 묻는다
    // (상황 루틴은 '상황이 생긴 날 중 한 날'로 세서, 상황 없이 한 날은 이번 주 달성에 들어가지 않음)
    if (r.anchor && r.anchor.type === 'situation' && !todayEvents(r.anchor.label, nowL()).length) {
      const label = r.anchor.label;
      const pick = await ask(q(label) + ' 상황도 같이 기록할까요?',
        '오늘은 아직 ' + q(label) + ' 상황을 누르지 않았어요. 상황 루틴은 상황이 생긴 날 중 실천한 날로 세요. 같이 기록하면 오늘 한 것이 ‘이번 주 상황 N번 중 M번’에 들어가요.',
        [{ label: '상황 기록하고 시작', value: 'record', primary: true }, { label: '상황 없이 시작', value: 'plain' }, { label: '취소', value: null, ghost: true }]);
      if (!pick) return;
      if (state.active) { blockedByActive(); return; }
      if (pick === 'record') { state.events = (state.events || []).concat({ id: uid('e'), label, at: new Date().toISOString() }); commit(); renderToday(); }
    }
    if (r.measure.type === 'none') { openPanel(r.id, 'start'); return; }
    startRoutine(r, r.baseMin);
  }

  function startRoutine(r, estimateMin, steps) {
    if (state.active) { blockedByActive(); return; }
    const now = new Date();
    const L = nowL();
    const anchor = anchorFor(r, L, dayContext(L));
    let planned = null;
    if (anchor.today && anchor.plannedMin != null) {
      const p = C.atMinutes(L.day, anchor.plannedMin).toISOString();
      if (C.delayMinutes(p, now.toISOString()) != null) planned = p;
    }
    state.active = {
      id: uid('t'), kind: 'routine', routineId: r.id, name: r.name, category: r.category, version: 'base',
      estimateMin, plannedStartAt: planned, startedAt: now.toISOString()
    };
    if (minFor(r)) state.active.minMin = minFor(r);
    if (steps) state.active.steps = steps;
    state.active.appMin = C.predict(estimateMin, routineCal(r));
    ui.panel = null;
    resetSteps('panel');
    if (commit()) showStatus('info', q(r.name) + ' 시작했어요.', (minFor(r) ? '최소 ' + minFor(r) + '분을 넘기면 완료예요. ' : '') + '새로고침하거나 탭을 닫아도 시작 시각부터 이어서 계산해요.');
    renderAll();
    $('activeTitle').focus();
  }

  function saveManualRoutine(r, actual, amount, estimate, daysAgo, steps) {
    const rec = Object.assign({
      id: uid('t'), kind: 'routine', routineId: r.id, name: r.name, category: r.category, version: 'base',
      estimateMin: estimate, actualMin: actual, amount: amountFor(r, amount), plannedStartAt: null, source: 'manual'
    }, manualSpan(daysAgo || 0, actual));
    if (minFor(r)) rec.minMin = minFor(r);
    if (steps) rec.steps = steps;
    state.records.push(rec);
    ui.panel = null;
    resetSteps('panel');
    if (commit()) showStatus('info', q(r.name) + ' ' + (daysAgo ? ['', '어제', '그저께'][daysAgo] + ' 기록으로 ' : '') + '저장했어요. 실제 ' + actual + '분 걸렸어요.', recordSummary(rec, r));
    renderAll();
    ($(ui.tab === 'routines' ? 'rdTitle' : 'todayH') || $('tab-' + ui.tab)).focus();
  }

  // ---------- 예상을 단계로 나누기 ----------
  /* 한 번의 시행 안에서 쓰는 선택 기능. 단계 합계가 그 시행의 예상 시간이 된다.
   * 상태는 key마다 ui.steps[key] = { open, rows: [{ name, min }] } */
  function stepsOf(key) { return ui.steps[key] || (ui.steps[key] = { open: false, rows: [], ai: false, busy: false, msg: null, opts: null }); }
  function resetSteps(key) { const o = ui.steps[key] && ui.steps[key].opts; ui.steps[key] = { open: false, rows: [], ai: false, busy: false, msg: null, opts: o || null }; }
  /* 예상 시간 칸: 단계가 있으면 합계로 채우고 잠근다 */
  function syncStepsEstimate(key, estId) {
    const st = stepsOf(key), est = $(estId);
    if (!est) return;
    const on = st.open && st.rows.length > 0;
    est.readOnly = on;
    est.classList.toggle('derived', on);
    if (on) {
      const sum = C.sumSteps(st.rows);
      est.value = sum ? String(sum) : '';
      if (est.getAttribute('aria-invalid')) setErr(estId, '');
    }
    const tot = $(key + 'Total');
    if (tot) {
      const sum = C.sumSteps(st.rows);
      const blank = st.rows.filter((t) => !(Number.isInteger(Number(t.min)) && Number(t.min) > 0)).length;
      tot.replaceChildren(...['합계 ', h('b', null, sum + '분'), blank ? h('span', { class: 'sub' }, ' · 시간이 빈 단계 ' + blank + '개') : null].filter(Boolean));
    }
    if (key === 'task') updateTaskHint();
  }
  /* o: { estId, routineId, category: () => 카테고리 이름, label: () => 제안 문구에 쓸 활동 이름, name: () => 할 일 이름, nameId: 이름 입력칸 id 또는 null, resetEst } */
  function refreshSteps(key, focusSel) {
    const st = stepsOf(key), old = $(key + 'Steps');
    if (!old || !st.opts) return;
    old.replaceWith(stepsBox(key, st.opts));
    syncStepsEstimate(key, st.opts.estId);
    if (focusSel) { const el = $(key + 'Steps').querySelector(focusSel); if (el) el.focus(); }
  }
  /* AI 추천받기 버튼과 안내 문구만 제자리에서 바꾼다 (입력 중인 칸을 건드리지 않게) */
  function paintAi(key) {
    const st = stepsOf(key), btn = $(key + 'Ai'), msg = $(key + 'AiMsg');
    if (btn) {
      btn.disabled = st.busy;
      btn.setAttribute('aria-busy', String(st.busy));
      btn.lastChild.textContent = st.busy ? '추천 받는 중…' : 'AI 추천받기';
    }
    if (msg) {
      msg.className = 'steps-ai-msg ' + (st.msg && st.msg.kind === 'err' ? 'err' : 'hint');
      msg.textContent = st.msg ? st.msg.text : '';
    }
  }
  /* 서버 함수(/api/steps)에 할 일 이름과 카테고리만 보내 단계 이름을 받는다. 받은 이름은 지금 단계 뒤에 덧붙이고, 시간은 비워 둔다 */
  async function askAi(key) {
    const st = stepsOf(key), o = st.opts;
    if (!o || st.busy) return;
    const name = o.name();
    if (!name) {
      st.msg = { kind: 'err', text: '할 일 이름을 먼저 적어 주세요.' };
      paintAi(key);
      const nm = o.nameId && $(o.nameId);
      if (nm) nm.focus();
      return;
    }
    st.busy = true; st.msg = null; paintAi(key);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 25000); // 서버 함수는 20초에서 끊는다
    let names = null, fail = '';
    try {
      const r = await fetch('/api/steps', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, category: o.category() }), signal: ctl.signal });
      let data = null;
      try { data = await r.json(); } catch (e) { data = null; }
      if (r.ok && data && Array.isArray(data.steps)) names = data.steps.filter((x) => typeof x === 'string' && x.trim()).map((x) => x.trim().slice(0, 30));
      else fail = (data && data.message) || ([404, 405, 501].includes(r.status) ? '이 주소에서는 AI 추천을 쓸 수 없어요 (서버 함수가 없어요). 배포된 주소에서 써 주세요. 직접 나눠도 돼요.' : 'AI 추천을 받지 못했어요. 잠시 뒤에 다시 눌러 주세요.');
    } catch (e) {
      fail = e && e.name === 'AbortError' ? 'AI 응답이 너무 늦어요. 잠시 뒤에 다시 눌러 주세요. 직접 나눠도 돼요.' : '연결할 수 없어요. 직접 나눠 주세요.';
    } finally { clearTimeout(timer); }
    if (ui.steps[key] !== st) return; // 그 사이 단계를 없앴다면 버린다
    st.busy = false;
    if (!names || !names.length) { st.msg = { kind: 'err', text: fail || 'AI 추천을 받지 못했어요.' }; paintAi(key); return; }
    st.rows = st.rows.filter((t) => t.name.trim() || String(t.min).trim());
    const have = new Set(st.rows.map((t) => t.name.trim()));
    const firstNew = st.rows.length;
    names.forEach((n) => { if (!have.has(n) && st.rows.length < C.MAX_STEPS) { have.add(n); st.rows.push({ name: n, min: '' }); } });
    const added = st.rows.length - firstNew;
    st.ai = st.ai || added > 0;
    const msg = { kind: 'info', text: added ? 'AI 추천 ' + added + '개를 추가했어요. 시간은 직접 적어 주세요. 단계는 고치거나 지워도 돼요.' : '새로 추가할 단계가 없었어요.' };
    refreshSteps(key, added ? '.step-list li:nth-child(' + (firstNew + 1) + ') .step-min' : null);
    // 새로 만든 안내 칸에 글을 넣어야 화면 읽기 프로그램이 읽어 준다
    setTimeout(() => { if (ui.steps[key] === st) { st.msg = msg; paintAi(key); } }, 60);
  }
  function stepsBox(key, o) {
    const st = stepsOf(key);
    st.opts = o;
    const box = h('div', { class: 'step-box', id: key + 'Steps' });
    const rerender = (focusSel) => refreshSteps(key, focusSel);
    const recent = () => C.recentSteps(state.records, { routineId: o.routineId, category: o.category() });
    if (!st.open) {
      box.append(h('button', {
        type: 'button', class: 'steps-open', 'aria-expanded': 'false',
        onclick: () => {
          st.open = true;
          const has = recent();
          if (!has && !st.rows.length) st.rows.push({ name: '', min: '' });
          rerender(has ? '.steps-use' : '.step-name');
        }
      }, svgIcon(ICON_STEPS, 15), '단계로 나눠서 예상하기'));
      return box;
    }
    const last = st.rows.length ? null : recent();
    box.append(h('div', { class: 'steps-head' }, h('b', null, '단계', st.ai ? h('span', { class: 'tag' }, 'AI 추천') : null),
      h('button', {
        type: 'button', class: 'steps-close',
        onclick: () => {
          resetSteps(key);
          const est = $(o.estId);
          est.readOnly = false; est.classList.remove('derived'); est.value = o.resetEst || '';
          rerender();
          est.focus();
        }
      }, '단계 없애기')));
    if (last) {
      box.append(h('div', { class: 'steps-sug' },
        h('span', null, svgIcon(ICON_HISTORY, 14), '지난 ' + q(o.label()) + '에서는 이렇게 나눴어요'),
        h('span', { class: 'rtags' }, last.map((n) => h('span', { class: 'rtag' }, n))),
        h('span', { class: 'row' },
          h('button', { type: 'button', class: 'btn small primary steps-use', onclick: () => { st.rows = last.map((n) => ({ name: n, min: '' })); rerender('.step-min'); } }, '이대로 쓰기'),
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => { st.rows = [{ name: '', min: '' }]; rerender('.step-name'); } }, '직접 나누기'))));
    }
    if (st.rows.length) {
      box.append(h('ul', { class: 'plain step-list' }, st.rows.map((t, i) => {
        const nameIn = h('input', { class: 'step-name', value: t.name, maxlength: '30', autocomplete: 'off', placeholder: '단계 ' + (i + 1), 'aria-label': '단계 ' + (i + 1) + ' 이름' });
        const minIn = h('input', { class: 'step-min', value: t.min, inputmode: 'numeric', autocomplete: 'off', placeholder: '분', 'aria-label': '단계 ' + (i + 1) + ' 시간 (분)' });
        nameIn.addEventListener('input', () => { t.name = nameIn.value; nameIn.removeAttribute('aria-invalid'); });
        minIn.addEventListener('input', () => { t.min = minIn.value; minIn.removeAttribute('aria-invalid'); syncStepsEstimate(key, o.estId); });
        const del = h('button', {
          type: 'button', class: 'step-del', 'aria-label': '단계 ' + (i + 1) + ' 지우기',
          onclick: () => {
            st.rows.splice(i, 1);
            rerender(st.rows.length ? '.step-list li:nth-child(' + Math.min(i + 1, st.rows.length) + ') .step-name' : '.steps-use, .steps-sug .btn');
          }
        }, svgIcon(ICON_X, 14));
        return h('li', { class: 'step-row' }, nameIn, minIn, del);
      })));
      if (st.rows.length < C.MAX_STEPS) {
        box.append(h('button', { type: 'button', class: 'steps-add', onclick: () => { st.rows.push({ name: '', min: '' }); rerender('.step-list li:last-child .step-name'); } }, svgIcon(ICON_PLUS, 14), '단계 추가'));
      }
      box.append(h('p', { class: 'steps-total', id: key + 'Total', 'aria-live': 'polite' }));
    }
    // 결과 아래: AI 추천받기. 보내는 것과 보내지 않는 것을 버튼 바로 아래에 적는다
    box.append(h('div', { class: 'steps-ai-box' },
      h('button', { type: 'button', class: 'steps-ai', id: key + 'Ai', 'aria-busy': String(st.busy), disabled: st.busy, onclick: () => askAi(key) },
        svgIcon(ICON_SPARK, 15), st.busy ? '추천 받는 중…' : 'AI 추천받기'),
      h('p', { class: 'hint' }, '누르면 할 일 이름과 카테고리만 AI에 보내요. 시간은 추천하지 않아요.'),
      h('p', { class: 'steps-ai-msg ' + (st.msg && st.msg.kind === 'err' ? 'err' : 'hint'), id: key + 'AiMsg', role: 'status' }, st.msg ? st.msg.text : '')));
    box.append(h('p', { class: 'err', id: key + 'StepsErr' }));
    return box;
  }
  function renderStepsBox(hostId, key, o) {
    $(hostId).replaceChildren(stepsBox(key, o));
    syncStepsEstimate(key, o.estId);
  }
  /* 제출 전 정리와 검사: 빈 단계는 버리고 이름·시간이 모두 있는지 본다. 단계를 안 쓰면 null, 잘못이면 false */
  function readSteps(key) {
    const st = stepsOf(key);
    if (!st.open) return null;
    st.rows = st.rows.filter((t) => t.name.trim() || String(t.min).trim());
    const box = $(key + 'Steps'), errEl = $(key + 'StepsErr');
    const fail = (msg, el) => {
      if (errEl) errEl.textContent = msg;
      if (el) { el.setAttribute('aria-invalid', 'true'); el.focus(); }
      return false;
    };
    if (errEl) errEl.textContent = '';
    if (!st.rows.length) return null;
    const lis = box ? [...box.querySelectorAll('.step-list li')] : [];
    for (let i = 0; i < st.rows.length; i++) {
      const t = st.rows[i];
      if (!t.name.trim()) return fail('단계 ' + (i + 1) + '의 이름을 적어 주세요', lis[i] && lis[i].querySelector('.step-name'));
      const m = C.checkMinutes(String(t.min));
      if (m) return fail('단계 ' + (i + 1) + ': ' + m, lis[i] && lis[i].querySelector('.step-min'));
    }
    return st.rows.map((t) => ({ name: t.name.trim(), min: Number(t.min) }));
  }

  /* 기록 줄 표시: 단계로 나눠 예상한 기록 (눌러 볼 것 없이 마우스를 올리면 단계가 보인다) */
  function stepsTag(rec) {
    if (!rec.steps || !rec.steps.length) return null;
    return h('span', { class: 'tag', title: rec.steps.map((t) => t.name + (t.actualMin != null ? ' ' + t.actualMin + '분 / 계획 ' : ' ') + t.min + '분').join(' · ') }, '단계 ' + rec.steps.length);
  }
  /* 단계 체크로 남은 단계별 시간 (실제 / 계획) */
  function stepTimes(rec) {
    if (!rec.steps || !rec.steps.some((t) => t.actualMin != null)) return null;
    return h('ul', { class: 'st-times' }, rec.steps.map((t) => h('li', null, h('span', null, t.name),
      h('span', { class: 'num' + (t.actualMin != null && t.actualMin >= t.min * 1.3 ? ' long' : '') },
        t.actualMin != null ? t.actualMin + '분' : '–', h('span', { class: 'sub' }, ' / ' + t.min)))));
  }

  // ---------- 시간표 사진으로 고정 일정 넣기 ----------
  /* 사진 한 장을 줄여서 서버 함수(/api/timetable)에 보내 수업 칸을 읽고, 후보를 확인·수정한 뒤 한꺼번에 넣는다.
   * 끝 시각은 칸 높이로 짐작한 값이라 틀릴 수 있어서, 넣기 전에 반드시 사용자가 고칠 수 있게 한다 */
  const TT_DAYS = [['월', 1], ['화', 2], ['수', 3], ['목', 4], ['금', 5], ['토', 6], ['일', 0]];
  function openTimetable(mode) {
    ui.ttReturn = document.activeElement;
    ui.tt = { mode: mode === 'ics' ? 'ics' : 'photo', stage: 'pick', preview: null, rows: [], msg: '', note: '' };
    $('ttTitle').textContent = ui.tt.mode === 'ics' ? '캘린더 파일로 넣기' : '시간표 사진으로 넣기';
    renderTimetable();
    const dlg = $('ttDialog');
    if (!dlg.open) { if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', ''); }
    const first = $('ttPick'); if (first) first.focus();
  }
  function closeTimetable() {
    const tt = ui.tt;
    if (!tt) return;
    if (tt.preview) URL.revokeObjectURL(tt.preview);
    ui.tt = null;
    const dlg = $('ttDialog');
    if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
    $('ttBody').replaceChildren();
    if (blocksOpen()) renderBlocksDialog();
    // 고정 일정 편집 창에서 열었다면 목록을 다시 그렸으니 새 단추로 초점을 돌려준다
    const back = ui.ttReturn;
    const target = back && document.contains(back) ? back : (blocksOpen() ? document.querySelector('#blocksList .tt-btn') : null);
    if (target) target.focus();
  }
  /* 휴대폰 화면 캡처는 크니까 브라우저에서 줄여서 보낸다 (긴 쪽 2000px 이하, JPEG) */
  async function shrinkImage(file, objectUrl) {
    const img = new Image();
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => { const e = new Error('image'); e.name = 'EncodingError'; reject(e); };
      img.src = objectUrl;
    });
    const s = Math.min(1, 2000 / Math.max(img.naturalWidth, img.naturalHeight));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(img.naturalWidth * s)); c.height = Math.max(1, Math.round(img.naturalHeight * s));
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    let url = '';
    for (const q of [0.85, 0.7, 0.55]) { url = c.toDataURL('image/jpeg', q); if (url.length < 3400000) break; }
    return url;
  }
  async function readTimetable(file) {
    const tt = ui.tt;
    if (!tt || tt.stage === 'busy') return;
    if (!/^image\//.test(file.type)) { tt.stage = 'error'; tt.msg = '사진 파일(JPG·PNG)을 골라 주세요.'; renderTimetable(); return; }
    if (tt.preview) URL.revokeObjectURL(tt.preview);
    tt.preview = URL.createObjectURL(file);
    tt.stage = 'busy'; tt.msg = '';
    renderTimetable();
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 40000); // 서버 함수는 28초에서 끊는다
    let blocks = null, fail = '';
    try {
      const image = await shrinkImage(file, tt.preview);
      const r = await fetch('/api/timetable', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ image }), signal: ctl.signal });
      let data = null;
      try { data = await r.json(); } catch (e) { data = null; }
      if (r.ok && data && Array.isArray(data.blocks)) blocks = data.blocks;
      else fail = (data && data.message) || ([404, 405, 501].includes(r.status) ? '이 주소에서는 사진으로 넣을 수 없어요 (서버 함수가 없어요). 배포된 주소에서 써 주세요.' : 'AI 응답을 받지 못했어요. 잠시 뒤에 다시 해 주세요.');
    } catch (e) {
      fail = e && e.name === 'AbortError' ? 'AI 응답이 너무 늦어요. 잠시 뒤에 다시 해 주세요.' : e && e.name === 'EncodingError' ? '사진을 열 수 없어요. 다른 사진으로 해 주세요.' : '연결할 수 없어요. 직접 넣어 주세요.';
    } finally { clearTimeout(timer); }
    if (ui.tt !== tt) return; // 그 사이 창을 닫았다면 버린다
    if (!blocks || !blocks.length) { tt.stage = 'error'; tt.msg = fail || '시간표를 읽지 못했어요.'; renderTimetable(); return; }
    tt.rows = blocks.map((b) => {
      const dup = state.blocks.some((x) => x.name === b.name && x.start === b.start && x.end === b.end && b.days.every((d) => x.days.includes(d)));
      return { on: !dup, dup, name: b.name, kind: KIND_ORDER.includes(b.kind) ? b.kind : '수업', days: b.days.slice(), start: b.start, end: b.end, err: '' };
    });
    tt.stage = 'review'; tt.msg = '';
    renderTimetable();
    const first = $('ttBody').querySelector('.tt-row input[type="text"]'); if (first) first.focus();
  }
  /* 캘린더 파일(.ics)은 브라우저에서 바로 읽는다. 서버나 AI로 보내지 않는다 */
  async function readIcs(file) {
    const tt = ui.tt;
    if (!tt || tt.stage === 'busy') return;
    if (!/\.ics$/i.test(file.name) && file.type !== 'text/calendar') { tt.stage = 'error'; tt.msg = '.ics 파일을 골라 주세요. 구글 캘린더에서 받은 zip 파일이라면 압축을 풀면 .ics 파일이 나와요.'; renderTimetable(); return; }
    if (file.size > 5 * 1024 * 1024) { tt.stage = 'error'; tt.msg = '파일이 너무 커요(5MB까지). 수업 일정이 있는 캘린더 하나만 내보내 주세요.'; renderTimetable(); return; }
    let text = '';
    try { text = await file.text(); } catch (e) { tt.stage = 'error'; tt.msg = '파일을 열 수 없어요.'; renderTimetable(); return; }
    if (ui.tt !== tt) return;
    const res = C.parseIcs(text, new Date());
    const sk = res.skipped;
    const skipText = [sk.once ? '한 번뿐인 일정 ' + sk.once + '개' : '', sk.allDay ? '종일 일정 ' + sk.allDay + '개' : '', sk.overnight ? '자정을 넘는 일정 ' + sk.overnight + '개' : '', sk.ended ? '이미 끝난 반복 일정 ' + sk.ended + '개' : '', sk.other ? '격주 등 다른 반복 ' + sk.other + '개' : ''].filter(Boolean).join(', ');
    if (!res.blocks.length) { tt.stage = 'error'; tt.msg = '매주 반복되는 일정을 찾지 못했어요.' + (skipText ? ' (건너뛴 것: ' + skipText + ')' : ''); renderTimetable(); return; }
    const MAX = 40;
    tt.rows = res.blocks.slice(0, MAX).map((b) => {
      const dup = state.blocks.some((x) => x.name === b.name && x.start === b.start && x.end === b.end && b.days.every((d) => x.days.includes(d)));
      return { on: !dup, dup, name: b.name, kind: KIND_ORDER.includes(b.kind) ? b.kind : '수업', kindKnown: KIND_ORDER.includes(b.kind), days: b.days.slice(), start: b.start, end: b.end, err: '' };
    });
    tt.note = (skipText ? '건너뛴 것: ' + skipText + '. ' : '') + (res.blocks.length > MAX ? '앞의 ' + MAX + '개만 보여요. ' : '');
    tt.stage = 'review'; tt.msg = '';
    renderTimetable();
    const first = $('ttBody').querySelector('.tt-row input[type="text"]'); if (first) first.focus();
  }
  function renderTimetable() {
    const tt = ui.tt, body = $('ttBody');
    if (!tt || !body) return;
    const put = (...nodes) => body.replaceChildren(...nodes.filter(Boolean)); // 빈 칸(null)이 글자로 찍히지 않게
    const preview = tt.preview ? h('img', { class: 'tt-preview', src: tt.preview, alt: '고른 시간표 사진' }) : null;
    if ((tt.stage === 'pick' || tt.stage === 'error') && tt.mode === 'ics') {
      const file = h('input', { type: 'file', id: 'ttFile', accept: '.ics,text/calendar', hidden: true });
      file.addEventListener('change', () => { if (file.files && file.files[0]) readIcs(file.files[0]); });
      put(
        h('p', { class: 'sub' }, '구글 캘린더 같은 캘린더 앱에서 내보낸 .ics 파일을 골라 주세요. 파일은 이 브라우저에서만 읽고, 서버나 AI로 보내지 않아요.'),
        h('p', { class: 'sub' }, '구글 캘린더(웹): 설정 › 가져오기/내보내기 › 내보내기를 누르면 zip 파일이 받아져요. 압축을 풀면 캘린더마다 .ics 파일이 있어요.'),
        h('p', { class: 'sub' }, '매주 반복되는 일정만 가져와요. 한 번뿐인 일정, 종일 일정, 자정을 넘는 일정, 격주 일정은 건너뛰어요.'),
        tt.msg ? h('p', { class: 'err', role: 'alert' }, tt.msg) : null,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', id: 'ttPick', onclick: () => file.click() }, svgIcon(ICON_CAL_FILE, 15), tt.stage === 'error' ? '다른 파일 고르기' : '파일 고르기'), file));
      return;
    }
    if (tt.stage === 'pick' || tt.stage === 'error') {
      const file = h('input', { type: 'file', id: 'ttFile', accept: 'image/*', hidden: true });
      file.addEventListener('change', () => { if (file.files && file.files[0]) readTimetable(file.files[0]); });
      put(
        h('p', { class: 'sub' }, '시간표 앱 화면을 캡처한 사진을 골라 주세요. 사진 한 장이 AI로 보내져 수업 칸을 읽고, 읽은 뒤에는 버려져요. 이름이나 학번 같은 개인정보는 가리고 올려도 돼요.'),
        h('p', { class: 'sub' }, '끝 시각은 칸의 높이로 짐작해서 틀릴 수 있어요. 읽은 뒤에 사진과 비교해서 고쳐 주세요.'),
        tt.msg ? h('p', { class: 'err', role: 'alert' }, tt.msg) : null,
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn primary', id: 'ttPick', onclick: () => file.click() }, svgIcon(ICON_IMAGE, 15), tt.stage === 'error' ? '다른 사진 고르기' : '사진 고르기'), file));
      return;
    }
    if (tt.stage === 'busy') {
      put(preview, h('p', { class: 'tt-busy', role: 'status' }, '시간표를 읽는 중이에요… 10초쯤 걸려요.'));
      return;
    }
    // review
    const count = () => tt.rows.filter((r) => r.on).length;
    const submit = h('button', { type: 'button', class: 'btn primary', id: 'ttSubmit' }, count() + '개 넣기');
    const sync = () => { submit.textContent = count() + '개 넣기'; };
    const list = h('ul', { class: 'plain tt-list' }, tt.rows.map((r, i) => {
      const on = h('input', { type: 'checkbox', checked: r.on, 'aria-label': '이 일정 넣기' });
      on.addEventListener('change', () => { r.on = on.checked; sync(); });
      const name = h('input', { type: 'text', value: r.name, maxlength: '50', autocomplete: 'off', 'aria-label': '일정 이름', class: 'tt-name' });
      name.addEventListener('input', () => { r.name = name.value; });
      // 종류: 고정 일정 편집 창과 같은 칩 모양(라디오), 줄마다 이름을 따로
      const kind = h('div', { class: 'daypick kindpick', role: 'radiogroup', 'aria-label': '종류' }, KIND_ORDER.map((k) => {
        const rb = h('input', { type: 'radio', name: 'ttKind' + i, value: k, checked: k === r.kind });
        rb.addEventListener('change', () => { if (rb.checked) r.kind = k; });
        return h('label', null, rb, h('span', null, k));
      }));
      const days = h('div', { class: 'daypick', role: 'group', 'aria-label': '요일' }, TT_DAYS.map(([label, d]) => {
        const cb = h('input', { type: 'checkbox', checked: r.days.includes(d) });
        cb.addEventListener('change', () => { r.days = cb.checked ? r.days.concat(d) : r.days.filter((x) => x !== d); });
        return h('label', null, cb, h('span', null, label));
      }));
      const start = h('input', { type: 'time', value: r.start, 'aria-label': '시작 시각' });
      start.addEventListener('input', () => { r.start = start.value; });
      const end = h('input', { type: 'time', value: r.end, 'aria-label': tt.mode === 'ics' ? '끝 시각' : '끝 시각 (사진에서 짐작한 값)' });
      end.addEventListener('input', () => { r.end = end.value; });
      return h('li', { class: 'tt-row' + (r.dup ? ' dup' : '') },
        h('div', { class: 'tt-line' }, on, name),
        kind,
        days,
        h('div', { class: 'tt-line' }, start, h('span', null, '–'), end, r.dup ? h('span', { class: 'tag' }, '이미 있어요') : null),
        h('p', { class: 'err', id: 'ttErr' + i, role: 'alert' }, r.err));
    }));
    submit.addEventListener('click', () => submitTimetable(list));
    put(
      h('div', { class: 'tt-top' }, preview, h('div', null,
        tt.mode === 'ics'
          ? h('p', { class: 'sub' }, '매주 반복되는 일정 ' + tt.rows.length + '개를 찾았어요. ' + (tt.rows.every((r) => r.kindKnown) ? '루틴메이커에서 내보낸 파일이라 종류도 그대로 넣었어요. ' : '종류를 모르는 일정은 ‘수업’으로 넣어 두었으니, 통학·알바·기타는 바꿔 주세요. ') + '넣지 않을 일정은 체크를 꺼 주세요.')
          : h('p', { class: 'sub' }, '읽은 일정 ' + tt.rows.length + '개예요. 끝 시각은 칸 높이로 짐작한 값이라 틀릴 수 있어요. 사진과 비교해서 고친 뒤에 넣어 주세요.'),
        tt.note ? h('p', { class: 'sub' }, tt.note) : null,
        h('p', { class: 'sub' }, '이미 있는 일정은 체크가 꺼져 있어요.'))),
      list,
      h('div', { class: 'row' }, submit, h('button', { type: 'button', class: 'btn ghost', onclick: () => { tt.stage = 'pick'; tt.rows = []; tt.note = ''; renderTimetable(); $('ttPick').focus(); } }, tt.mode === 'ics' ? '다른 파일로' : '다른 사진으로')));
  }
  function submitTimetable(list) {
    const tt = ui.tt;
    if (!tt) return;
    let firstBad = null;
    tt.rows.forEach((r, i) => {
      r.err = '';
      if (!r.on) return;
      const nameErr = C.checkName(r.name), dayErr = r.days.length ? '' : '요일을 하나 이상 골라 주세요';
      const range = nameErr || dayErr ? null : C.checkTimeRange(r.start, r.end);
      r.err = nameErr || dayErr || (range ? range.msg : '');
      r.errField = nameErr ? 'name' : dayErr ? 'days' : range ? range.field : '';
      const el = list.children[i] && list.children[i].querySelector('.err');
      if (el) el.textContent = r.err;
      if (r.err && firstBad === null) firstBad = i;
    });
    if (firstBad !== null) {
      const row = list.children[firstBad], field = tt.rows[firstBad].errField;
      const f = field === 'days' ? row.querySelector('.daypick input') : field === 'start' ? row.querySelectorAll('input[type="time"]')[0] : field === 'end' ? row.querySelectorAll('input[type="time"]')[1] : row.querySelector('input[type="text"]');
      row.scrollIntoView({ block: 'nearest' });
      if (f) f.focus();
      return;
    }
    const picked = tt.rows.filter((r) => r.on);
    if (!picked.length) { const el = list.parentElement.querySelector('#ttSubmit'); if (el) el.focus(); return; }
    picked.forEach((r) => state.blocks.push({ id: uid('b'), name: r.name.trim(), kind: r.kind, days: DAY_ORDER.filter((d) => r.days.includes(d)), start: r.start, end: r.end }));
    if (commit()) showStatus('info', picked.length + '개를 고정 일정에 넣었어요.', '캘린더 탭 시간표와 오늘 탭 빈 시간에서 확인해 보세요. 고치려면 고정 일정 편집에서 해요.');
    closeTimetable();
    renderAll();
  }

  // ---------- 다른 활동 ----------
  function updateTaskHint() {
    const cat = $('tCategory').value.trim() || '기타';
    const est = Number($('tEstimate').value);
    const same = state.records.filter((r) => r.category === cat && C.finished(r));
    let text;
    if (same.length < C.CALIBRATE_FROM) {
      text = q(cat) + ' 기록이 ' + (same.length ? same.length + '개예요' : '아직 없어요') + '. 3개 이상 쌓이면 실제로 걸릴 시간을 알려 드려요.';
    } else {
      const cal = C.ratioOf(same);
      text = q(cat) + ' 카테고리는 보통 ' + ratioText(cal.ratio) + ' 걸렸어요' + (cal.hi > cal.lo ? ' (대부분 ' + cal.lo.toFixed(1) + '~' + cal.hi.toFixed(1) + '배)' : '') + '.';
      if (!C.checkMinutes($('tEstimate').value)) text += ' ' + est + '분으로 잡으면 실제로는 약 ' + C.round5(est * cal.ratio) + '분 걸릴 거예요.';
    }
    const L = nowL();
    const cur = C.computeGaps(dayContext(L).blocks, L.weekday, state.settings, L.nowMin).find((g) => g.state === 'now');
    if (state.blocks.length && cur) text += ' 지금 빈 시간은 ' + C.fmtDuration(cur.remaining) + ' 남았어요.';
    $('tHint').textContent = text;
  }

  function bindTaskForm() {
    const toggle = () => {
      const m = $('tManual').checked;
      $('tActualField').hidden = !m;
      $('tDayField').hidden = !m;
      if (m) $('tDay').replaceChildren(...dayChoices().map((c) => h('option', { value: c.value }, c.label)));
      $('tSubmit').textContent = m ? '기록 저장' : '시작';
      if (!m) setErr('tActual', '');
    };
    $('tManual').addEventListener('change', toggle);
    ['tCategory', 'tEstimate'].forEach((id) => $(id).addEventListener('input', updateTaskHint));
    $('tCategory').addEventListener('input', () => syncCatChips('tCategory'));
    // 카테고리를 바꾸면 "지난 단계" 제안도 그 카테고리 기준으로 다시
    $('tCategory').addEventListener('input', () => { if (!stepsOf('task').rows.length) renderStepsBox('tSteps', 'task', taskStepsOpts()); });
    renderStepsBox('tSteps', 'task', taskStepsOpts());
    ['tName', 'tCategory', 'tEstimate', 'tActual'].forEach((id) => $(id).addEventListener('input', () => {
      if ($(id).getAttribute('aria-invalid')) setErr(id, '');
    }));

    $('taskForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const form = $('taskForm');
      clearErrs(form);
      const manual = $('tManual').checked;
      const steps = readSteps('task');
      if (steps === false) return;
      // 단계를 모두 비웠으면 보통 입력으로 돌아간다
      if (steps === null) syncStepsEstimate('task', 'tEstimate');
      const errs = [
        setErr('tName', C.checkName($('tName').value)),
        setErr('tCategory', C.checkCategory($('tCategory').value)),
        setErr('tEstimate', C.checkMinutes($('tEstimate').value))
      ];
      if (manual) errs.push(setErr('tActual', C.checkMinutes($('tActual').value)));
      if (focusFirst(errs)) return;
      if (!manual && state.active) { blockedByActive('taskFormErr'); return; }

      const name = $('tName').value.trim();
      const category = $('tCategory').value.trim() || '기타';
      const est = Number($('tEstimate').value);
      const now = new Date();
      if (manual) {
        const act = Number($('tActual').value);
        const rec = Object.assign({
          id: uid('t'), kind: 'task', routineId: null, name, category, version: null, estimateMin: est, actualMin: act,
          amount: null, plannedStartAt: null, source: 'manual'
        }, manualSpan(Number($('tDay').value) || 0, act));
        if (steps) rec.steps = steps;
        state.records.push(rec);
        if (commit()) showStatus('info', q(name) + ' 기록했어요.', recordSummary(rec, null));
      } else {
        state.active = {
          id: uid('t'), kind: 'task', routineId: null, name, category, version: null, estimateMin: est,
          appMin: C.predict(est, C.calibration(state.records, { category })),
          plannedStartAt: null, startedAt: now.toISOString()
        };
        if (steps) state.active.steps = steps;
        if (commit()) showStatus('info', q(name) + ' 시작했어요.', '새로고침하거나 탭을 닫아도 시작 시각부터 이어서 계산해요.');
      }
      $('tName').value = '';
      $('tEstimate').value = '';
      $('tActual').value = '';
      $('tManual').checked = false;
      resetSteps('task');
      renderStepsBox('tSteps', 'task', taskStepsOpts());
      $('tEstimate').readOnly = false; $('tEstimate').classList.remove('derived');
      toggle();
      renderAll();
      if (dialog) closeEditDialog(); // 창은 닫고, 초점은 시작했으면 하는 중 카드, 아니면 다른 활동 버튼으로
      else if (manual) $('tName').focus(); else $('activeTitle').focus();
    });
  }

  // ---------- 루틴 색 ----------
  const COLOR_NAMES = { blue: '파랑', orange: '주황', purple: '보라', pink: '분홍', lime: '연두', sky: '하늘', mustard: '겨자', brown: '갈색' };
  function colorOf(r) { return (r && r.color) || 'blue'; }
  function rc(r) { return 'rc-' + colorOf(r); }
  /* 아직 안 쓴 색부터. 다 쓰면 순서대로 다시 */
  function nextColor(exceptId) {
    const used = state.routines.filter((x) => x.id !== exceptId).map((x) => x.color);
    return S.COLORS.find((c) => !used.includes(c)) || S.COLORS[state.routines.length % S.COLORS.length];
  }

  function svgIcon(d, size) {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', String(size || 16)); svg.setAttribute('height', String(size || 16));
    svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '2'); svg.setAttribute('stroke-linecap', 'round'); svg.setAttribute('stroke-linejoin', 'round');
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.append(path);
    return svg;
  }
  const ICON_NEXT = 'M9 6l6 6-6 6';
  const ICON_BACK = 'M15 6l-6 6 6 6';
  const ICON_ARROW = 'M5 12h14M13 6l6 6-6 6';
  const ICON_CLOCK = 'M3 12a9 9 0 1 0 18 0a9 9 0 1 0 -18 0M12 7v5l3 2';
  const ICON_SIGNAL = 'M6 5v6a3 3 0 0 0 3 3h10M15 10l4 4-4 4';
  const ICON_ANYTIME = 'M6 20v-2a6 6 0 1 1 12 0v2a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1zM6 4v2a6 6 0 1 0 12 0V4a1 1 0 0 0-1-1H7a1 1 0 0 0-1 1z';
  const ICON_REPEAT = 'M4 12V9a3 3 0 0 1 3-3h13M17 3l3 3-3 3M20 12v3a3 3 0 0 1-3 3H4M7 21l-3-3 3-3';
  const ICON_TIMER = 'M5 13a7 7 0 1 0 14 0a7 7 0 0 0-14 0zM14.5 10.5L12 13M17 8l1-1M14 3h-4';
  const ICON_CATEGORY = 'M4 6h16M4 12h10M4 18h6';
  const ICON_STEPS = 'M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01';
  const ICON_HISTORY = 'M12 8v4l2 2M3.05 11a9 9 0 1 1 .5 4M3 4v7h7';
  const ICON_PLUS = 'M12 5v14M5 12h14';
  const ICON_IMAGE = 'M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM8.5 9.5h.01M4 16l4-4 4 4 3-3 5 5';
  const ICON_CAL_FILE = 'M4 7a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM16 3v4M8 3v4M4 11h16M12 14v4M10 16l2 2 2-2';
  const ICON_SPARK = 'M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9zM19 16l.7 1.8L21.5 18.5l-1.8.7L19 21l-.7-1.8L16.5 18.5l1.8-.7z';
  const ICON_X = 'M18 6L6 18M6 6l12 12';
  const ICON_SPROUT = 'M12 21v-8M12 13C12 9 9.5 6.5 5 6.5 5 10.5 7.5 13 12 13ZM12 13C12 9.5 14.5 7.5 19 7.5 19 11 16.5 13 12 13Z';

  // ========== 루틴 ==========
  /* 이번 주 작은 막대: 요일 루틴은 월~일 칸, 주 N회는 N칸, 상황 루틴은 이번 주 상황 수만큼 */
  /* 기본·최소 시간 변경 이력: 기록 사이 구분선과 다시 보정하는 기준점 */
  function noteChange(r, baseMin, minMin, by) {
    if (r.baseMin === baseMin && r.minMin === minMin) return false;
    r.history = (r.history || []).concat({ at: new Date().toISOString(), baseMin, minMin, fromBase: r.baseMin, fromMin: r.minMin, by });
    return true;
  }

  /* 주 보기 칸 속 이름: 칸이 좁으면 줄을 바꾸고, 칸 높이에 들어가는 줄 수까지만 보여 준다 (넘치면 …) */
  function evLabel(name, hh) {
    const lines = Math.max(1, Math.floor((hh - 3) / 13));
    return h('span', { 'aria-hidden': 'true', class: 'ev-name' + (hh < 20 ? ' tight' : ''), style: '--lines:' + lines }, name);
  }

  function weekStrip(r, week) {
    const L = nowL();
    const ws = week || C.startOfWeek(L.day);
    const done = C.doneDays(state.records, r.id, ws, C.addDays(ws, 7), L.shift);
    const todayIdx = C.dayKey(ws) === C.dayKey(C.startOfWeek(L.day)) ? C.mondayIndex(L.day) : -1;
    let cells = [];
    const sc = C.scheduleOf(r);
    if (sc === 'days') {
      cells = [0, 1, 2, 3, 4, 5, 6].map((i) => {
        const d = C.addDays(ws, i);
        const on = r.days.includes(d.getDay());
        return done[C.dayKey(d)] ? 'hit' : (!on ? 'off' : i === todayIdx ? 'now' : 'empty');
      });
    } else if (sc === 'weekly') {
      const n = Object.keys(done).length;
      for (let i = 0; i < r.perWeek; i++) cells.push(i < n ? 'hit' : 'empty');
    } else {
      const wk = C.situationProgress(r, sitEnv(), ws, C.addDays(ws, 7));
      for (let i = 0; i < wk.occ; i++) cells.push(i < wk.hit ? 'hit' : 'empty');
    }
    if (!cells.length) return null;
    return h('span', { class: 'strip', 'aria-hidden': 'true' }, cells.map((c) => h('span', { class: 's-' + c })));
  }

  function routineSummary(r) {
    const now = new Date();
    const st = C.streak(r, sitEnv(now));
    let week;
    if (C.isSituation(r)) { const wk = C.situationWeek(r, sitEnv(now)); week = wk.occ ? '이번 주 ' + wk.occ + '번 중 ' + wk.hit + '번' : '이번 주는 아직 상황 없음'; }
    else week = '이번 주 ' + C.weekDone(state.records, r.id, now, shift()) + '/' + weekTarget(r);
    return [anchorPhrase(r), C.isSituation(r) ? null : goalText(r), week, st.current ? streakText(st) : null].filter(Boolean).join(' · ');
  }

  /* 칩: 아이콘 + 짧은 글. 루틴 종류 아이콘은 시계(시각) · 꺾인 화살표(상황) · 모래시계(아무 때나) */
  function rtag(icon, text) { return h('span', { class: 'rtag' }, svgIcon(icon, 13), text); }
  function kindTag(r, text) {
    const kind = C.routineKind(r);
    return rtag(kind === 'time' ? ICON_CLOCK : kind === 'situation' ? ICON_SIGNAL : ICON_ANYTIME,
      text || (kind === 'time' ? r.anchor.time : kind === 'situation' ? anchorPhrase(r) : '아무 때나'));
  }
  function freqTag(r) {
    const sc = C.scheduleOf(r);
    return sc === 'situation' ? null : rtag(ICON_REPEAT, sc === 'days' ? daysGoal(r.days) : perWeekText(r.perWeek));
  }
  /* 연속 기록: 새싹 + 숫자 (0이면 없음). 큰 배지는 루틴 목록, 작은 알약은 줄 안에서 */
  /* 자라는 단계: 씨앗 1–2 · 새싹 3–6 · 잎 7–13 · 꽃 14+ (0이면 씨앗). 이름은 쓰지 않고 그림으로만 */
  const STAGE_ICON = {
    seed: 'M8 16.5a4 3 0 1 0 8 0a4 3 0 1 0-8 0M5 20.5h14',
    sprout: ICON_SPROUT,
    leaf: 'M12 21V9M12 16c0-3-2.5-5-6-5c0 3 2.5 5 6 5zM12 12c0-3 2.5-5 6-5c0 3-2.5 5-6 5zM12 9c0-2 1-4 3-5',
    flower: 'M12 22v-9M9.8 4.8a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M13.4 8.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M6.2 8.4a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0M9.8 12a2.2 2.2 0 1 0 4.4 0a2.2 2.2 0 1 0-4.4 0'
  };
  function stageOf(n) { return n >= 14 ? 'flower' : n >= 7 ? 'leaf' : n >= 3 ? 'sprout' : 'seed'; }
  function stageIcon(n, size) { return svgIcon(STAGE_ICON[stageOf(n)], size); }
  function streakPill(r, st) {
    return st.current ? h('span', { class: 'spill ' + rc(r) }, stageIcon(st.current, 13), st.current + st.unit) : null;
  }

  /* 루틴 카드 속: 이름, 조건·빈도 칩, 이번 주 막대와 숫자, 오른쪽 연속 배지 (읽어 주는 문장은 따로) */
  function rcardBody(r) {
    const sc = C.scheduleOf(r);
    const tags = [kindTag(r), freqTag(r)];
    let count;
    if (sc === 'situation') { const wk = C.situationWeek(r, sitEnv()); count = wk.occ ? '상황 ' + wk.occ + '번 중 ' + wk.hit + '번' : '이번 주 상황 없음'; }
    else count = C.weekDone(state.records, r.id, new Date(), shift()) + '/' + weekTarget(r);
    const st = C.streak(r, sitEnv());
    return [
      h('span', { class: 'rc-dot', 'aria-hidden': 'true' }),
      h('span', { class: 'rcard-main' },
        h('span', { class: 'rcard-name' }, r.name),
        h('span', { class: 'rtags', 'aria-hidden': 'true' }, tags),
        h('span', { class: 'rweek', 'aria-hidden': 'true' }, weekStrip(r), h('span', { class: 'rweek-n' }, count)),
        h('span', { class: 'sr-only' }, kindName(r) + ', ' + routineSummary(r))),
      h('span', { class: 'sbadge' + (st.current ? '' : ' zero'), 'aria-hidden': 'true' }, stageIcon(st.current, 18), h('b', null, String(st.current)), h('small', null, st.unit))
    ];
  }

  function renderRoutines() {
    const box = $('routinesDyn');
    const open = ui.routine && findRoutine(ui.routine);
    if (isWide() && state.routines.length) {
      const sel = open || state.routines[0];
      box.replaceChildren(h('div', { class: 'cols rt-cols' },
        h('aside', { class: 'rt-list', 'aria-label': '내 루틴' },
          h('div', { class: 'section-head' }, h('h2', { class: 'with-help' }, '내 루틴 ' + state.routines.length + '개', stageHelpBtn())),
          stageBanner(),
          routineList((r) => h('button', { type: 'button', class: 'rcard ' + rc(r) + (r.id === sel.id ? ' on' : ''), id: 'rc-' + r.id, 'aria-current': r.id === sel.id ? 'true' : null, onclick: () => openRoutine(r.id) },
            rcardBody(r))),
          h('button', { type: 'button', class: 'new-btn', id: 'btnNewRoutine', onclick: openNewRoutine }, '+ 새 루틴 만들기')),
        h('section', { class: 'rt-detail', 'aria-labelledby': 'rdTitle' }, routineDetail(sel))));
      return;
    }
    if (open) { box.replaceChildren(...routineDetail(open)); return; }
    ui.routine = null;
    const nodes = [h('h2', { class: 'sr-only' }, '내 루틴'),
      h('button', { type: 'button', class: 'new-btn', id: 'btnNewRoutine', onclick: openNewRoutine }, '+ 새 루틴 만들기')];
    if (!state.routines.length) {
      nodes.push(emptyBox('아직 루틴이 없어요.', '위의 ‘새 루틴 만들기’로 주 1회처럼 작게 하나 만들어 보세요. 한 번에 한두 개로 시작하는 편이 오래가요.'));
    } else {
      nodes.push(h('div', { class: 'section-head' }, h('h3', { class: 'with-help' }, '내 루틴 ' + state.routines.length + '개', stageHelpBtn())));
      const banner = stageBanner();
      if (banner) nodes.push(banner);
      nodes.push(...routineList((r) => h('button', { type: 'button', class: 'rcard ' + rc(r), id: 'rc-' + r.id, onclick: () => openRoutine(r.id) }, rcardBody(r))));
    }
    box.replaceChildren(...nodes);
  }

  /* 루틴 목록: 종류 필터 칩(루틴 3개 이상) + 검색창(루틴이 많아 스크롤이 길어질 때, 8개 이상)
     다시 그리지 않고 항목을 숨겼다 보였다 해서 입력 중 초점이 그대로 남는다 */
  const RT_SEARCH_MIN = 8;
  const RT_FILTER_MIN = 3;
  const RT_KINDS = [['all', '전체'], ['time', '시각'], ['situation', '상황'], ['anytime', '아무 때나']];
  function routineList(cardOf) {
    const all = state.routines;
    const withSearch = all.length >= RT_SEARCH_MIN;
    const withChips = all.length >= RT_FILTER_MIN;
    if (!withSearch) ui.rtQuery = '';
    if (!withChips) ui.rtKind = 'all';
    const count = (k) => k === 'all' ? all.length : all.filter((r) => C.routineKind(r) === k).length;
    const items = all.map((r) => {
      const li = h('li', null, cardOf(r));
      li.dataset.kind = C.routineKind(r);
      li.dataset.text = (r.name + ' ' + anchorPhrase(r)).toLowerCase();
      return li;
    });
    const list = h('ul', { class: 'rcards', role: 'list' }, items);
    const note = h('p', { class: 'sub rt-note', role: 'status' });
    const empty = h('div', { class: 'rt-empty', hidden: true });
    const apply = () => {
      const qy = ui.rtQuery.trim().toLowerCase();
      let shown = 0;
      items.forEach((li) => {
        const ok = (ui.rtKind === 'all' || li.dataset.kind === ui.rtKind) && (!qy || li.dataset.text.includes(qy));
        li.hidden = !ok;
        if (ok) shown++;
      });
      const filtered = ui.rtKind !== 'all' || qy;
      note.textContent = filtered && shown ? shown + '개 보여요' : '';
      empty.hidden = !!shown;
      if (!shown) {
        const what = [ui.rtKind !== 'all' ? RT_KINDS.find((k) => k[0] === ui.rtKind)[1] + ' 루틴' : '', qy ? '‘' + ui.rtQuery.trim() + '’' : ''].filter(Boolean).join(' · ');
        empty.replaceChildren(h('p', null, what + '에 맞는 루틴이 없어요.'),
          h('button', { type: 'button', class: 'btn small', onclick: () => { ui.rtKind = 'all'; ui.rtQuery = ''; if (input) input.value = ''; chips.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.kind === 'all'))); apply(); (input || chips[0]).focus(); } }, '조건 지우기'));
      }
    };
    let input = null;
    let chips = [];
    const bar = [];
    if (withSearch) {
      input = h('input', { type: 'search', id: 'rtSearch', placeholder: '이름이나 시작 신호로 찾기', autocomplete: 'off', value: ui.rtQuery });
      input.value = ui.rtQuery;
      input.addEventListener('input', () => { ui.rtQuery = input.value; apply(); });
      bar.push(h('div', { class: 'rt-search' }, h('label', { for: 'rtSearch', class: 'sr-only' }, '루틴 찾기'), input));
    }
    if (withChips) {
      chips = RT_KINDS.map(([k, label]) => {
        const n = count(k);
        const b = h('button', { type: 'button', 'aria-pressed': String(ui.rtKind === k), disabled: k !== 'all' && !n },
          label, h('span', { class: 'num rt-n' }, String(n)));
        b.dataset.kind = k;
        b.addEventListener('click', () => {
          ui.rtKind = k;
          chips.forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
          apply();
        });
        return b;
      });
      bar.push(h('div', { class: 'chips rt-chips', role: 'group', 'aria-label': '루틴 종류로 거르기' }, chips));
    }
    apply();
    return bar.length ? [h('div', { class: 'rt-tools' }, bar), note, list, empty] : [list];
  }

  // ---------- 루틴 상세: 루틴 하나에 관한 모든 것 ----------
  function openRoutine(id) {
    if (!findRoutine(id)) return;
    ui.routine = id;
    if (ui.panel && ui.panel.where === 'routines' && ui.panel.routineId !== id) ui.panel = null;
    ui.editRecord = null;
    if (ui.tab !== 'routines') switchTab('routines');
    else { renderRoutines(); setHash(); }
    try { window.scrollTo(0, 0); } catch (e) { /* 무시 */ }
    const t = $('rdTitle');
    if (t) t.focus();
  }
  function closeRoutine() {
    const id = ui.routine;
    ui.routine = null;
    if (ui.panel && ui.panel.where === 'routines') ui.panel = null;
    renderRoutines();
    setHash();
    const card = $('rc-' + id);
    (card || $('btnNewRoutine')).focus();
  }

  /* 오늘 할 차례인지 한 줄로 */
  function todayLine(info) {
    const r = info.r, a = info.anchor;
    if (info.doneToday) return '오늘 했어요';
    if (info.todo) {
      if (a.today && a.plannedMin != null) return C.fmtHM(a.plannedMin) + (a.type === 'block' || a.type === 'routine' || a.type === 'situation' ? '부터 할 차례예요' : '에 할 차례예요');
      if (a.type === 'dayoff') return '쉬는 날이라 오늘 할 차례예요';
      return C.scheduleOf(r) === 'weekly' ? '이번 주 ' + (info.target - info.done) + '번 남았어요' : '오늘 할 차례예요';
    }
    if (info.situation) return a.type === 'block' && !a.today ? anchorShort(r, a) : '오늘은 아직 상황이 없어요';
    if (C.scheduleOf(r) === 'weekly') return '이번 주 횟수를 채웠어요';
    return '오늘은 쉬는 요일이에요';
  }

  function routineDetail(r) {
    const L = nowL();
    const ctx = dayContext(L);
    const gaps = C.computeGaps(ctx.blocks, L.weekday, state.settings, L.nowMin);
    const info = routineInfo(r, L, gaps, ctx);
    const st = info.streak;
    const nodes = [];

    nodes.push(h('button', { type: 'button', class: 'back-btn', id: 'rdBack', onclick: closeRoutine }, svgIcon(ICON_BACK), '내 루틴'));

    // 1. 머리
    nodes.push(h('div', { class: 'rd-head ' + rc(r) },
      h('span', { class: 'rd-badge', 'aria-hidden': 'true' }),
      h('div', { class: 'rd-title' },
        h('h2', { id: 'rdTitle', tabindex: '-1' }, r.name),
        h('span', { class: 'sr-only' }, kindName(r) + ' · ' + r.category),
        h('span', { class: 'rtags', 'aria-hidden': 'true' }, kindTag(r), freqTag(r), rtag(ICON_CATEGORY, r.category))),
      pencilBtn(q(r.name) + ' 고치기', () => editRoutine(r.id), 'rd-edit')));

    // 2. 지금 상태
    const status = h('section', { class: 'card rd-status', 'aria-labelledby': 'rdTodayH' },
      h('div', { class: 'rd-today' },
        h('div', null, h('span', { class: 'sub' }, '오늘'), h('h3', { id: 'rdTodayH' }, todayLine(info))),
        state.active ? null : h('button', { type: 'button', class: 'btn primary', id: 'rdStart', onclick: () => onStartRoutine(r) }, '시작')),
      info.todo && !info.doneToday ? fitLine(info) : null,
      h('div', { class: 'tiles' },
        h('div', { class: 'tile' }, h('span', null, '이번 주'), h('b', null, info.situation ? info.done + ' / ' + info.target + '번' : info.done + ' / ' + info.target)),
        h('div', { class: 'tile accent ' + rc(r) }, h('span', { class: 'tile-ic' }, stageIcon(st.current, 14), '연속'), h('b', null, st.current + st.unit)),
        h('div', { class: 'tile' }, h('span', null, '최고'), h('b', null, st.best + st.unit))),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn small ghost', onclick: () => openPanel(r.id, 'manual') }, '타이머 없이 기록')));
    if (ui.panel && ui.panel.routineId === r.id && ui.panel.where === 'routines') status.append(routinePanel(r));
    nodes.push(status);

    // 3. 규칙
    nodes.push(h('section', { class: 'card', 'aria-labelledby': 'rdRuleH' },
      h('h3', { id: 'rdRuleH' }, '규칙'),
      h('p', { class: 'rule-chips' }, h('span', { class: 'rchip' }, anchorPhrase(r)), svgIcon(ICON_ARROW), h('span', { class: 'sr-only' }, ' 그러면 '),
        h('span', { class: 'rchip ' + rc(r) + ' on' }, r.name)),
      h('dl', { class: 'facts-dl' },
        h('dt', null, '얼마나 자주'), h('dd', null, goalText(r)),
        h('dt', null, '시간'), h('dd', null, '기본 ' + r.baseMin + '분 · 최소 ' + r.minMin + '분',
          info.cal ? h('span', { class: 'sub' }, ' (기록 기준 보통 ' + info.predBase + '분' + (C.lastChange(r) ? ', 바꾼 뒤 기록으로' : '') + ')')
            : C.lastChange(r) ? h('span', { class: 'sub' }, ' (바꾼 뒤 기록이 3개 쌓이면 다시 보정해요)') : null),
        h('dt', null, '분량'), h('dd', null, measureText(r.measure)),
        h('dt', null, '완료 기준'), h('dd', null, r.measure.type === 'fixed' ? '정한 분량 끝내기' : '최소 ' + r.minMin + '분 넘기기'),
        r.anchor && r.anchor.type === 'block' && findBlock(r.anchor.blockId) ? [h('dt', null, '신호 요일'), h('dd', null, daysText(findBlock(r.anchor.blockId).days))] : null)));

    // 4. 기록 달력
    nodes.push(recordCalendar(r, L));

    // 5. 변화
    nodes.push(changeSection(r));

    // 6. 루티의 제안 (이 루틴 것만)
    const sugs = actionable(activeSuggestions()).filter((s) => s.routineId === r.id);
    if (sugs.length) {
      nodes.push(h('section', { class: 'card', 'aria-labelledby': 'rdSugH' },
        h('h3', { id: 'rdSugH', class: 'with-ruti' }, rutiFace(28), '루티의 제안'),
        h('ul', { class: 'suggest-list' }, sugs.map((s) => {
          const v = suggestionView(s);
          return h('li', { class: 'suggest' },
            h('p', null, v.text),
            h('details', { class: 'why' }, h('summary', null, '왜 이 제안이에요?'), h('p', null, v.why)),
            h('div', { class: 'row' },
              v.apply ? h('button', { type: 'button', class: 'btn small primary', onclick: () => applySuggestion(s) }, v.apply) : null,
              v.edit ? h('button', { type: 'button', class: 'btn small primary', onclick: () => { dismissSuggestion(s.key); commit(); editRoutine(r.id); } }, '루틴 고치기') : null,
              h('button', { type: 'button', class: 'btn small ghost', onclick: () => { dismissSuggestion(s.key); commit(); afterSuggestion(); } }, '이번 주는 넘어가기')));
        }))));
    }

    // 7. 연결
    const next = state.routines.filter((x) => x.anchor && x.anchor.type === 'routine' && x.anchor.routineId === r.id);
    const prev = r.anchor && r.anchor.type === 'routine' ? findRoutine(r.anchor.routineId) : null;
    if (next.length || prev) {
      const link = (x) => h('button', { type: 'button', class: 'rlink ' + rc(x), onclick: () => openRoutine(x.id) }, h('span', { class: 'rc-dot', 'aria-hidden': 'true' }), x.name);
      nodes.push(h('section', { class: 'card', 'aria-labelledby': 'rdLinkH' },
        h('h3', { id: 'rdLinkH' }, '이어지는 루틴'),
        prev ? h('p', { class: 'link-row' }, link(prev), h('span', { class: 'sub' }, '끝내면'), svgIcon(ICON_ARROW), h('b', null, r.name)) : null,
        next.map((x) => h('p', { class: 'link-row' }, h('b', null, r.name), h('span', { class: 'sub' }, '끝내면'), svgIcon(ICON_ARROW), link(x)))));
    }

    // 8. 최근 기록
    nodes.push(recentRecords(r));
    if (!isWide()) return nodes;
    // 넓은 화면: 머리·지금 상태 아래 두 칸 (왼쪽 달력·규칙·연결, 오른쪽 변화·제안·기록). 뒤로 가기는 없음
    const by = (id) => nodes.find((n) => n.getAttribute && n.getAttribute('aria-labelledby') === id) || null;
    return [nodes[1], nodes[2], h('div', { class: 'rd-cols' },
      h('div', { class: 'rd-col' }, by('rdCalH'), by('rdRuleH'), by('rdLinkH')),
      h('div', { class: 'rd-col' }, by('rdChangeH'), by('rdSugH'), by('rdRecH')))];
  }

  /* 지난 5주 달력: 한 날을 루틴 색으로 칠한다. 요일 루틴은 할 날이 아닌 날, 상황 루틴은 상황이 없던 날을 옅게 */
  function recordCalendar(r, L) {
    const ws = C.addDays(C.startOfWeek(L.day), -28), we = C.addDays(C.startOfWeek(L.day), 7);
    const done = C.doneDays(state.records, r.id, ws, we, L.shift);
    const occ = C.isSituation(r) ? C.occurrenceDays(r, sitEnv(), ws, we) : null;
    const todayKey = C.dayKey(L.day);
    const made = C.dayKey(C.startOfDay(new Date(Date.parse(r.createdAt) - L.shift * 60000)));
    let count = 0;
    const cells = [];
    for (let i = 0; i < 35; i++) {
      const d = C.addDays(ws, i), k = C.dayKey(d);
      const hit = !!done[k];
      if (hit) count += 1;
      const future = k > todayKey, before = k < made;
      const idle = !hit && (future || before || (C.scheduleOf(r) === 'days' && !r.days.includes(d.getDay())) || (occ && !occ[k]));
      cells.push(h('span', {
        class: 'cc' + (hit ? ' hit' : '') + (idle ? ' idle' : '') + (k === todayKey ? ' today' : ''),
        title: (d.getMonth() + 1) + '/' + d.getDate() + (hit ? ' 했어요' : '')
      }, String(d.getDate())));
    }
    return h('section', { class: 'card', 'aria-labelledby': 'rdCalH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'rdCalH' }, '지난 5주'), h('span', { class: 'sub' }, count + '일 했어요')),
      h('div', { class: 'cc-grid ' + rc(r), role: 'img', 'aria-label': '지난 5주 동안 ' + count + '일 했어요' },
        DAY_ORDER.map((d) => h('span', { class: 'cc-h', 'aria-hidden': 'true' }, C.DAY_NAMES[d])), cells),
      h('div', { class: 'legend ' + rc(r), 'aria-hidden': 'true' }, h('span', { class: 'lg-hit' }, '한 날'), h('span', { class: 'lg-today' }, '오늘'),
        C.isSituation(r) ? h('span', { class: 'lg-idle' }, '상황 없던 날')
          : C.scheduleOf(r) === 'days' && r.days.length < 7 ? h('span', { class: 'lg-idle' }, '쉬는 요일') : null));
  }

  /* 변화: 최근 걸린 시간 막대(기본·최소 선)와 관찰 문장 */
  function changeSection(r) {
    const recs = state.records.filter((x) => x.routineId === r.id).sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt));
    const sec = h('section', { class: 'card', 'aria-labelledby': 'rdChangeH' }, h('h3', { id: 'rdChangeH' }, '변화'));
    if (!recs.length) { sec.append(h('p', { class: 'sub' }, '아직 기록이 없어요. 한 번 해 보면 여기에 걸린 시간이 쌓여요.')); return sec; }
    const act = C.activityStats(state.records, [r])[0];
    if (act.box && act.box.n >= C.CALIBRATE_FROM) {
      const b = act.box;
      sec.append(h('p', { class: 'gap-big' }, '기본 ' + r.baseMin + '분 대비 보통 ', h('b', null, pctText(b.med)),
        h('span', { class: 'sub' }, ' (최근 ' + b.n + '번' + (C.lastChange(r) ? ', 바꾼 뒤' : '') + (b.n >= 5 ? ' · ' + rangeText(b) : '') + ')')));
      const bt = C.backtest(state.records, state.routines, (x) => x.routineId === r.id);
      if (bt) sec.append(btLine(bt, ''));
    }
    const last = recs.slice(-10);
    const top = Math.max(r.baseMin * 1.3, ...last.map((x) => x.actualMin));
    const pct = (m) => Math.min(100, m / top * 100);
    // 보통 시간은 횟수로 센 기록만 (최소 미만·그만둔 일은 막대로만 보인다)
    const counted = recs.filter(C.countsAsDone).slice(-5);
    const med = counted.length ? C.median(counted.map((x) => x.actualMin)) : null;
    sec.append(
      h('div', { class: 'section-head' }, h('span', null, '걸린 시간 ', h('span', { class: 'sub' }, '최근 ' + last.length + '번')), med != null ? h('b', null, '보통 ' + Math.round(med) + '분') : null),
      h('div', { class: 'tbars ' + rc(r), role: 'img', 'aria-label': '최근 ' + last.length + '번 걸린 시간: ' + last.map((x) => x.actualMin).join(', ') + '분' },
        last.map((x, i) => {
          const changed = C.lastChange(r);
          const mark = changed && i > 0 && Date.parse(last[i - 1].startedAt) < Date.parse(changed) && Date.parse(x.startedAt) >= Date.parse(changed);
          return [mark ? h('i', { class: 'tchange', title: '여기서 시간을 바꿨어요' }) : null,
            h('span', { class: 'tb' + (C.countsAsDone(x) ? '' : ' short'), style: 'height:' + pct(x.actualMin) + '%', title: dateText(x.startedAt) + ' ' + x.actualMin + '분' })];
        }),
        h('i', { class: 'tline base', style: 'bottom:' + pct(r.baseMin) + '%' }, h('em', null, '기본 ' + r.baseMin + '분')),
        h('i', { class: 'tline min', style: 'bottom:' + pct(r.minMin) + '%' }, h('em', null, '최소 ' + r.minMin + '분'))),
      h('p', { class: 'sub' }, C.durationSentence(C.observeDuration(state.records, r), r)));
    if (r.anchor) {
      const text = C.delaySentence(C.observeDelay(state.records, r), anchorLabel(r));
      sec.append(h('div', { class: 'obs' }, h('span', { class: 'label' }, '시작 신호부터 시작까지'),
        h('p', null, text || '시작 신호가 있는 날 타이머로 시작하면 시작까지 걸린 시간을 기록해요.')));
    }
    return sec;
  }

  function changeRow(c) {
    const bits = [];
    if (c.baseMin !== c.fromBase) bits.push('기본 ' + c.fromBase + '분 → ' + c.baseMin + '분');
    if (c.minMin !== c.fromMin) bits.push('최소 ' + c.fromMin + '분 → ' + c.minMin + '분');
    return h('li', { class: 'rd-change' }, h('span', null, dateText(c.at) + ' ' + bits.join(', ') + (c.by === 'ruti' ? ' (루티 제안)' : ' (직접 고침)')),
      h('span', { class: 'sub' }, '여기서부터 다시 예상'));
  }

  function recentRecords(r) {
    const all = state.records.filter((x) => x.routineId === r.id).sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
    if (ui.recLimit.id !== r.id) ui.recLimit = { id: r.id, n: 10 };
    const list = all.slice(0, ui.recLimit.n);
    const sec = h('section', { class: 'card', 'aria-labelledby': 'rdRecH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'rdRecH' }, '기록'), h('span', { class: 'sub num' }, all.length + '개')));
    if (!all.length) { sec.append(h('p', { class: 'sub' }, '아직 기록이 없어요.')); return sec; }
    const ins = C.stepInsight(all.filter(C.finished));
    if (ins) sec.append(h('p', { class: 'st-insight' }, '단계 체크로 보면 ' + q(ins.name) + josa(ins.name, '이', '가') + ' 계획보다 보통 ' + C.round1(ins.ratio) + '배 걸려요 (' + ins.n + '번)'));
    else if (all.some((x) => x.steps && x.steps.length) && !all.some((x) => x.steps && x.steps.some((t) => t.actualMin != null))) sec.append(h('p', { class: 'sub' }, '하는 중에 단계를 체크하면 단계마다 걸린 시간이 남아요.'));
    // 기록 사이에 시간을 바꾼 시점 (최신 기록부터 내려가며, 그 기록보다 뒤에 바꾼 것을 위에 끼운다)
    const changes = (r.history || []).slice().sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    let ci = 0;
    const rows = [];
    list.forEach((x) => {
      while (ci < changes.length && Date.parse(changes[ci].at) > Date.parse(x.startedAt)) rows.push(changeRow(changes[ci++]));
      rows.push(x);
    });
    if (list.length === all.length) while (ci < changes.length) rows.push(changeRow(changes[ci++]));
    sec.append(h('ul', { class: 'plain rd-recs' }, rows.map((x) => {
      if (x.nodeType) return x;
      const li = h('li', { id: 'rrec-' + x.id },
        h('div', { class: 'rd-rec' },
          h('span', null, dateText(x.startedAt) + ' ', h('span', { class: 'num' }, clockText(x.startedAt))),
          h('span', null, h('b', null, x.actualMin + '분'), !C.finished(x) ? h('span', { class: 'tag' }, '그만둠') : C.countsAsDone(x) ? null : h('span', { class: 'tag' }, '최소 미만'), x.source === 'manual' ? h('span', { class: 'tag' }, '직접 입력') : null, stepsTag(x)),
          pencilBtn(q(x.name) + ' ' + dateText(x.startedAt) + ' 기록 고치기', () => (ui.editRecord === x.id ? closeRecordEdit(x.id) : openRecordEdit(x.id, 'detail')), 'edit')));
      const times = stepTimes(x);
      if (times) li.append(times);
      if (ui.editRecord === x.id && ui.editWhere === 'detail') li.append(recordEditForm(x, r));
      return li;
    })));
    if (all.length > list.length) {
      sec.append(h('button', {
        type: 'button', class: 'btn small', onclick: () => {
          const at = list.length;
          ui.recLimit.n += 10;
          renderRoutines();
          const btns = document.querySelectorAll('.rd-recs .edit');
          if (btns[at]) btns[at].focus();
        }
      }, '더 보기 (' + (all.length - list.length) + '개 남음)'));
    }
    return sec;
  }

  function deleteRoutine(id) {
    const r = findRoutine(id);
    if (!r) return;
    if (state.active && state.active.routineId === id) {
      showStatus('error', '진행 중인 루틴은 지울 수 없어요.', '먼저 끝내거나 그만둔 뒤 지워 주세요.');
      renderRoutines();
      $('btnFinish').focus();
      return;
    }
    const chained = state.routines.filter((x) => x.anchor && x.anchor.type === 'routine' && x.anchor.routineId === id);
    chained.forEach((x) => { x.anchor = null; x.perWeek = x.perWeek || 3; });
    state.routines = state.routines.filter((x) => x.id !== id);
    if (ui.routine === id) { ui.routine = null; setHash(); }
    if (ui.editRoutine === id) resetRoutineForm();
    if (ui.panel && ui.panel.routineId === id) ui.panel = null;
    if (commit()) showStatus('info', q(r.name) + ' 루틴을 지웠어요.', '기록은 돌아보기에 남아 있어요.' +
      (chained.length ? ' ' + chained.map((x) => q(x.name)).join(', ') + josa(chained[chained.length - 1].name, '은', '는') + ' 이제 아무 때나 루틴(주 ' + chained[0].perWeek + '회)이에요.' : ''));
    renderAll();
    ($('btnNewRoutine') || $('tab-routines')).focus();
  }

  function setRoutineDays(days) { document.querySelectorAll('input[name="rDay"]').forEach((el) => { el.checked = days.includes(Number(el.value)); }); }
  function checkedRoutineDays() { return [...document.querySelectorAll('input[name="rDay"]:checked')].map((el) => Number(el.value)).sort(); }

  function selectedRadio(name) { const el = document.querySelector('input[name="' + name + '"]:checked'); return el ? el.value : null; }
  function setRadio(name, value) { document.querySelectorAll('input[name="' + name + '"]').forEach((el) => { el.checked = el.value === value; }); }

  const SITUATION_ANCHORS = ['block', 'routine', 'dayoff', 'situation'];
  /* 고른 루틴 종류와 상황 종류 → 시작 신호 종류: time | none | block | routine | dayoff | situation | null(아직) */
  function getAnchorType() {
    const kind = selectedRadio('rKind');
    if (kind === 'time') return 'time';
    if (kind === 'anytime') return 'none';
    if (kind === 'situation') return selectedRadio('rSit');
    return null;
  }
  function setAnchorType(type) {
    if (type === 'time') { setRadio('rKind', 'time'); setRadio('rSit', ''); }
    else if (type === 'none') { setRadio('rKind', 'anytime'); setRadio('rSit', ''); }
    else if (SITUATION_ANCHORS.includes(type)) { setRadio('rKind', 'situation'); setRadio('rSit', type); }
    else { setRadio('rKind', ''); setRadio('rSit', ''); }
  }
  /* 앞 단계를 정하면 다음 단계가 아래에 나타난다 (고칠 때는 모두 보임) */
  function toggleRoutineFields() {
    const editing = !!ui.editRoutine;
    const nameOk = editing || $('rName').value.trim() !== '';
    const kind = selectedRadio('rKind');
    const a = getAnchorType();
    $('stepKind').hidden = !nameOk;
    $('stepDetail').hidden = !(nameOk && kind);
    $('rTimeDetail').hidden = kind !== 'time';
    $('rSitDetail').hidden = kind !== 'situation';
    $('stepRest').hidden = !(nameOk && kind && (kind !== 'situation' || a));
    $('rAnchorBlockField').hidden = a !== 'block';
    $('rAnchorRoutineField').hidden = a !== 'routine';
    $('rAnchorSituationField').hidden = a !== 'situation';
    // 상황 루틴은 "주 N회" 대신 "상황이 올 때마다"
    const each = kind === 'situation';
    $('rPerWeekField').hidden = !kind || each;
    $('rEachField').hidden = !each || !a;
    const freq = selectedRadio('rFreq');
    $('rDaysField').hidden = freq !== 'days';
    $('rWeeklyField').hidden = freq !== 'weekly';
    const m = selectedRadio('rMeasure');
    $('rFixedField').hidden = m !== 'fixed';
    $('rCountField').hidden = m !== 'count';
  }

  function syncAnchorBlocks() {
    const sel = $('rAnchorBlock');
    const keep = sel.value;
    if (!state.blocks.length) {
      sel.replaceChildren(h('option', { value: '' }, '먼저 캘린더 탭에서 고정 일정을 넣어 주세요'));
      sel.disabled = true;
      return;
    }
    sel.disabled = false;
    const sorted = state.blocks.slice().sort((a, b) =>
      DAY_ORDER.indexOf(a.days.slice().sort((x, y) => DAY_ORDER.indexOf(x) - DAY_ORDER.indexOf(y))[0]) -
      DAY_ORDER.indexOf(b.days.slice().sort((x, y) => DAY_ORDER.indexOf(x) - DAY_ORDER.indexOf(y))[0]) ||
      C.toMin(a.end) - C.toMin(b.end));
    sel.replaceChildren(...sorted.map((b) => h('option', { value: b.id }, b.name + ' 끝나면 (' + daysText(b.days) + ' ' + b.end + ')')));
    if (keep && findBlock(keep)) sel.value = keep;
  }
  /* 다른 루틴을 끝내면: 고치는 루틴 자신은 뺀다 */
  function syncAnchorRoutines() {
    const sel = $('rAnchorRoutine');
    const keep = sel.value;
    const list = state.routines.filter((r) => r.id !== ui.editRoutine);
    if (!list.length) {
      sel.replaceChildren(h('option', { value: '' }, '먼저 다른 루틴을 하나 만들어 주세요'));
      sel.disabled = true;
    } else {
      sel.disabled = false;
      sel.replaceChildren(...list.map((r) => h('option', { value: r.id }, r.name + ' 끝내면')));
      if (keep && list.some((r) => r.id === keep)) sel.value = keep;
    }
    $('situationList').replaceChildren(...situationLabels().map((l) => h('option', { value: l })));
  }

  function resetRoutineForm() {
    ui.editRoutine = null;
    const form = $('routineForm');
    clearErrs(form);
    $('rName').value = '';
    $('rCategory').value = '공부';
    syncCatChips('rCategory');
    $('rPerWeek').value = '3';
    setRadio('rFreq', 'days');
    setRoutineDays([0, 1, 2, 3, 4, 5, 6]);
    $('rBase').value = '';
    $('rMin').value = '';
    setAnchorType(null);
    setRadio('rColor', nextColor());
    $('rAnchorTime').value = '';
    $('rAnchorSituation').value = '';
    setRadio('rMeasure', 'count');
    $('rCountUnit').value = '장';
    $('rFixedAmount').value = '';
    $('rFixedUnit').value = '';
    $('rSubmit').textContent = '루틴 만들기';
    $('rCancel').hidden = true;
    $('rDelete').hidden = true;
    $('rDeleteConfirm').hidden = true;
    syncAnchorBlocks();
    syncAnchorRoutines();
    toggleRoutineFields();
  }

  /* 새 루틴 만들기: 빈 폼을 화면 위 창으로 */
  function openNewRoutine() {
    if (ui.tab !== 'routines') switchTab('routines');
    resetRoutineForm();
    openEditDialog('routineForm', '새 루틴 만들기', () => $('btnNewRoutine') || $('tab-routines'), resetRoutineForm);
    $('rCancel').hidden = false;
    $('rCancel').textContent = '취소';
  }

  function editRoutine(id) {
    const r = findRoutine(id);
    if (!r) return;
    resetRoutineForm();
    ui.editRoutine = id;
    syncAnchorRoutines();
    $('rName').value = r.name;
    $('rCategory').value = r.category;
    syncCatChips('rCategory');
    $('rPerWeek').value = String(r.perWeek && r.perWeek < 7 ? r.perWeek : 3);
    if (C.scheduleOf(r) === 'weekly') setRadio('rFreq', 'weekly');
    else { setRadio('rFreq', 'days'); setRoutineDays(r.days || [0, 1, 2, 3, 4, 5, 6]); }
    $('rBase').value = String(r.baseMin);
    $('rMin').value = String(r.minMin);
    const a = r.anchor;
    if (a && a.type === 'block' && findBlock(a.blockId)) { setAnchorType('block'); $('rAnchorBlock').value = a.blockId; }
    else if (a && a.type === 'time') { setAnchorType('time'); $('rAnchorTime').value = a.time; }
    else if (a && a.type === 'routine' && findRoutine(a.routineId)) { setAnchorType('routine'); $('rAnchorRoutine').value = a.routineId; }
    else if (a && a.type === 'situation') { setAnchorType('situation'); $('rAnchorSituation').value = a.label; }
    else if (a && a.type === 'dayoff') setAnchorType('dayoff');
    else setAnchorType('none');
    setRadio('rMeasure', r.measure.type);
    if (r.measure.type === 'fixed') { $('rFixedAmount').value = String(r.measure.amount); $('rFixedUnit').value = r.measure.unit; }
    if (r.measure.type === 'count') $('rCountUnit').value = r.measure.unit;
    $('rSubmit').textContent = '고친 내용 저장';
    $('rCancel').hidden = false;
    $('rCancel').textContent = '수정 취소';
    $('rDelete').hidden = false;
    toggleRoutineFields();
    setRadio('rColor', colorOf(r));
    openEditDialog('routineForm', q(r.name) + ' 고치기', () => $('rdTitle') || $('rc-' + id) || $('tab-routines'), resetRoutineForm);
  }

  // ---------- 고치기 대화상자 ----------
  /* 고치기는 화면 위 대화상자로 띄운다. 기존 입력 폼을 대화상자 안으로 옮겼다가 닫을 때 제자리로 돌려놓아서
   * 입력 검사·저장 코드를 그대로 쓴다. returnTo: 닫은 뒤 초점을 돌려줄 요소를 찾는 함수 */
  let dialog = null;
  function openEditDialog(formId, title, returnTo, onClose) {
    if (dialog) closeEditDialog();
    const form = $(formId);
    const home = document.createComment('form-home');
    form.before(home);
    dialog = { form, home, returnTo, onClose };
    $('editDialogTitle').textContent = title;
    $('editDialogBody').append(form);
    const dlg = $('editDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    const first = form.querySelector('input:not([type="radio"]):not([type="checkbox"]), select');
    if (first) first.focus();
  }
  function closeEditDialog() {
    const d = dialog;
    if (!d) return;
    dialog = null; // close 이벤트가 다시 불러도 한 번만 처리
    d.home.replaceWith(d.form);
    const dlg = $('editDialog');
    if (dlg.open) { if (typeof dlg.close === 'function') dlg.close(); else dlg.removeAttribute('open'); }
    if (d.onClose) d.onClose();
    const target = d.returnTo && d.returnTo();
    if (target) target.focus();
  }
  /* 가이드: 활동 다섯 가지가 어떻게 나뉘는지 */
  function openGuide() {
    const dlg = $('guideDialog');
    ui.guideReturn = document.activeElement;
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    $('guideClose').focus();
  }
  /* 설정 창: 하루 설정 · 공휴일 설정 · 기록 관리 */
  function openSettings() {
    const dlg = $('settingsDialog');
    $('settingsStatus').className = 'status';
    $('settingsStatus').replaceChildren();
    fillSettingsForm();
    renderHolidayInfo();
    $('sampleBox').hidden = !!hasAnyData();
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    $('settingsClose').focus();
  }
  function closeSettings() {
    const dlg = $('settingsDialog');
    if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
  }
  function bindSettings() {
    $('btnSettings').addEventListener('click', openSettings);
    $('settingsClose').addEventListener('click', closeSettings);
    $('settingsDialog').addEventListener('click', (ev) => { if (ev.target === $('settingsDialog')) closeSettings(); });
    $('settingsDialog').addEventListener('close', () => { $('importConfirm').hidden = true; $('clearConfirm').hidden = true; $('btnSettings').focus(); });
  }

  /* 자라는 단계 안내: 루틴 탭의 ? 로 언제든, 루틴이 있을 때 처음 한 번은 목록 위에 */
  function stageCards() {
    const st = [['seed', '씨앗', '1–2'], ['sprout', '새싹', '3–6'], ['leaf', '잎', '7–13'], ['flower', '꽃', '14+']];
    return h('div', { class: 'stage-cards' }, st.map(([k, name, n]) => h('div', { class: 'stage-card st-' + k },
      svgIcon(STAGE_ICON[k], 26), h('b', null, name), h('span', { class: 'num' }, n))));
  }
  function openStageGuide(ev) {
    ui.guideReturn = ev && ev.currentTarget ? ev.currentTarget : document.activeElement;
    const d = $('stageDialog');
    $('stageBody').replaceChildren(stageCards(),
      h('p', null, '카드 오른쪽 숫자는 끊기지 않고 이어 온 횟수예요. 매일·요일 루틴은 일, 주 몇 번 루틴은 주, 상황 루틴은 번으로 세요.'),
      h('p', { class: 'sub' }, '한 번 놓쳐도 바로 다시 하면 이어져요. 숫자가 커지면 그림이 씨앗에서 꽃으로 자라요.'));
    if (d.showModal) d.showModal(); else d.setAttribute('open', '');
  }
  function stageBanner() {
    if (state.settings.stageGuideSeen || !state.routines.length) return null;
    return h('section', { class: 'stage-banner', 'aria-labelledby': 'stageBH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'stageBH' }, '이어 가면 루틴이 자라요'), h('span', { class: 'kind-tag situation' }, '처음 한 번')),
      stageCards(),
      h('p', { class: 'sub' }, '오른쪽 숫자는 끊기지 않고 이어 온 횟수예요. 한 번 놓쳐도 바로 다시 하면 이어져요.'),
      h('div', { class: 'now-foot' }, h('span', { class: 'sub' }, '다시 보려면 위의 ? 를 눌러요'),
        h('button', {
          type: 'button', class: 'btn primary small', onclick: () => {
            state.settings = Object.assign({}, state.settings, { stageGuideSeen: true });
            commit(); renderRoutines(); const b = document.querySelector('.stage-help'); if (b) b.focus();
          }
        }, '알겠어요')));
  }
  function stageHelpBtn() {
    return h('button', { type: 'button', class: 'help-btn stage-help', 'aria-label': '자라는 단계 알아보기', title: '자라는 단계 알아보기', onclick: openStageGuide },
      svgIcon('M3 12a9 9 0 1 0 18 0a9 9 0 1 0-18 0M9.5 9.5a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6v.6M12 17h.01', 20));
  }

  function bindGuide() {
    $('sitClose').addEventListener('click', closeSitDialog);
    $('sitDialog').addEventListener('click', (ev) => { if (ev.target === $('sitDialog')) closeSitDialog(); });
    $('sitDialog').addEventListener('close', () => { if (ui.sitReturn && document.contains(ui.sitReturn)) ui.sitReturn.focus(); });
    const closeStage = () => { const d = $('stageDialog'); if (d.open) { if (d.close) d.close(); else d.removeAttribute('open'); } };
    $('stageClose').addEventListener('click', closeStage);
    $('stageDialog').addEventListener('click', (ev) => { if (ev.target === $('stageDialog')) closeStage(); });
    $('stageDialog').addEventListener('close', () => { if (ui.guideReturn && document.contains(ui.guideReturn)) ui.guideReturn.focus(); });
    document.querySelectorAll('[data-guide]').forEach((el) => el.addEventListener('click', openGuide));
    const close = () => { const dlg = $('guideDialog'); if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); } };
    $('guideClose').addEventListener('click', close);
    $('guideDialog').addEventListener('click', (ev) => { if (ev.target === $('guideDialog')) close(); });
    $('guideDialog').addEventListener('close', () => { if (ui.guideReturn && document.contains(ui.guideReturn)) ui.guideReturn.focus(); });
  }

  function bindEditDialog() {
    $('editDialogClose').addEventListener('click', closeEditDialog);
    $('editDialog').addEventListener('close', () => { if (!$('editDialog').open) closeEditDialog(); }); // Esc (늦게 온 close 이벤트가 다시 연 창을 닫지 않게)
    $('editDialog').addEventListener('click', (ev) => { if (ev.target === $('editDialog')) closeEditDialog(); }); // 바깥 누르기
  }

  function bindRoutineForm() {
    document.querySelectorAll('input[name="rKind"], input[name="rSit"], input[name="rMeasure"]').forEach((el) => el.addEventListener('change', () => {
      if (el.name === 'rKind') setErr('stepKind', '', 'rKindErr');
      if (el.name === 'rSit') setErr('rSitDetail', '', 'rAnchorErr');
      toggleRoutineFields();
    }));
    $('rName').addEventListener('input', toggleRoutineFields);
    // 루틴 색 고르기 (1단계)
    $('rColorSwatches').replaceChildren(...S.COLORS.map((c) => h('label', { class: 'sw rc-' + c, title: COLOR_NAMES[c] },
      h('input', { type: 'radio', name: 'rColor', value: c }), h('span', { class: 'sw-dot', 'aria-hidden': 'true' }), h('span', { class: 'sr-only' }, COLOR_NAMES[c]))));
    $('rPerWeek').addEventListener('change', toggleRoutineFields);
    document.querySelectorAll('input[name="rFreq"]').forEach((el) => el.addEventListener('change', toggleRoutineFields));
    document.querySelectorAll('.quick-days [data-days]').forEach((b) => b.addEventListener('click', () => {
      setRoutineDays(b.dataset.days.split(',').map(Number));
      setErr('rDaysField', '', 'rDaysErr');
    }));
    document.querySelectorAll('input[name="rDay"]').forEach((el) => el.addEventListener('change', () => setErr('rDaysField', '', 'rDaysErr')));
    $('rCancel').addEventListener('click', () => { if (dialog) closeEditDialog(); else resetRoutineForm(); });
    // 지우기는 고치기 창 안에서, 한 번 더 묻고
    $('rDelete').addEventListener('click', () => {
      const r = findRoutine(ui.editRoutine);
      if (!r) return;
      const chained = state.routines.filter((x) => x.anchor && x.anchor.type === 'routine' && x.anchor.routineId === r.id);
      $('rDeleteText').textContent = q(r.name) + ' 루틴을 지울까요? 지금까지의 기록은 돌아보기에 남아요.' +
        (chained.length ? ' 이 루틴을 끝내면 시작하던 ' + chained.map((x) => q(x.name)).join(', ') + josa(chained[chained.length - 1].name, '은', '는') + ' 아무 때나 루틴이 돼요.' : '');
      $('rDeleteConfirm').hidden = false;
      $('rDeleteNo').focus();
    });
    $('rDeleteNo').addEventListener('click', () => { $('rDeleteConfirm').hidden = true; $('rDelete').focus(); });
    $('rDeleteYes').addEventListener('click', () => {
      const id = ui.editRoutine;
      closeEditDialog();
      deleteRoutine(id);
    });
    $('rCategory').addEventListener('input', () => syncCatChips('rCategory'));
    ['rName', 'rCategory', 'rBase', 'rMin', 'rFixedAmount', 'rFixedUnit', 'rCountUnit', 'rAnchorTime', 'rAnchorBlock', 'rAnchorRoutine', 'rAnchorSituation'].forEach((id) =>
      $(id).addEventListener('input', () => { if ($(id).getAttribute('aria-invalid')) setErr(id, '', id.startsWith('rAnchor') ? 'rAnchorErr' : null); }));

    $('routineForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const form = $('routineForm');
      clearErrs(form);
      const errs = [
        setErr('rName', C.checkName($('rName').value)),
        setErr('rCategory', C.checkCategory($('rCategory').value))
      ];
      const baseMsg = C.checkMinutes($('rBase').value);
      errs.push(setErr('rBase', baseMsg));
      let minMsg = C.checkMinutes($('rMin').value);
      if (!minMsg && !baseMsg && Number($('rMin').value) >= Number($('rBase').value)) minMsg = '최소 시간은 기본보다 짧게 적어 주세요';
      errs.push(setErr('rMin', minMsg));

      const anchorType = getAnchorType();
      let anchor = null;
      if (!selectedRadio('rKind')) errs.push(setErr('stepKind', '어떤 루틴인지 골라 주세요', 'rKindErr'));
      else if (!anchorType) errs.push(setErr('rSitDetail', '어떤 상황이 되면 할지 골라 주세요', 'rAnchorErr'));
      if (anchorType === 'block') {
        if (!$('rAnchorBlock').value || !findBlock($('rAnchorBlock').value)) errs.push(setErr('rAnchorBlock', '고정 일정을 골라 주세요. 없다면 캘린더 탭에서 먼저 넣어 주세요', 'rAnchorErr'));
        else anchor = { type: 'block', blockId: $('rAnchorBlock').value };
      } else if (anchorType === 'time') {
        if (isNaN(C.toMin($('rAnchorTime').value))) errs.push(setErr('rAnchorTime', '시작할 시각을 골라 주세요', 'rAnchorErr'));
        else {
          anchor = { type: 'time', time: $('rAnchorTime').value };
          // 하루 끝을 넘기면 오늘 탭 판단과 캘린더가 맞지 않으므로 저장 전에 알린다
          const fit = baseMsg ? '' : C.checkAnchorFits(anchor.time, Number($('rBase').value), state.settings);
          if (fit) errs.push(setErr('rAnchorTime', fit, 'rAnchorErr'));
        }
      } else if (anchorType === 'routine') {
        const rid = $('rAnchorRoutine').value;
        if (!rid || !findRoutine(rid) || rid === ui.editRoutine) errs.push(setErr('rAnchorRoutine', '어느 루틴을 끝내면 시작할지 골라 주세요', 'rAnchorErr'));
        else anchor = { type: 'routine', routineId: rid };
      } else if (anchorType === 'situation') {
        const msg = C.checkSituationLabel($('rAnchorSituation').value);
        if (msg) errs.push(setErr('rAnchorSituation', msg, 'rAnchorErr'));
        else anchor = { type: 'situation', label: $('rAnchorSituation').value.trim() };
      } else if (anchorType === 'dayoff') {
        anchor = { type: 'dayoff' };
      }

      // 얼마나 자주: 상황 루틴은 상황이 올 때마다, 그 밖에는 요일 또는 주 몇 번
      const isSit = SITUATION_ANCHORS.includes(anchorType);
      const freqDays = !isSit && selectedRadio('rFreq') === 'days';
      const freqWeekly = !isSit && selectedRadio('rFreq') === 'weekly';
      if (freqDays && !checkedRoutineDays().length) errs.push(setErr('rDaysField', '요일을 하나 이상 골라 주세요', 'rDaysErr'));

      const measureType = selectedRadio('rMeasure');
      let measure = { type: 'none' };
      if (measureType === 'fixed') {
        errs.push(setErr('rFixedAmount', C.checkAmount($('rFixedAmount').value)));
        errs.push(setErr('rFixedUnit', C.checkUnit($('rFixedUnit').value)));
        measure = { type: 'fixed', amount: Number($('rFixedAmount').value), unit: $('rFixedUnit').value.trim() };
      } else if (measureType === 'count') {
        errs.push(setErr('rCountUnit', C.checkUnit($('rCountUnit').value)));
        measure = { type: 'count', unit: $('rCountUnit').value.trim() };
      }
      if (focusFirst(errs)) return;

      const data = {
        name: $('rName').value.trim(),
        category: $('rCategory').value.trim() || '기타',
        perWeek: freqWeekly ? Number($('rPerWeek').value) : null,
        days: freqDays ? checkedRoutineDays() : null,
        baseMin: Number($('rBase').value),
        minMin: Number($('rMin').value),
        anchor, measure,
        color: selectedRadio('rColor') || nextColor(ui.editRoutine)
      };
      const editing = ui.editRoutine && findRoutine(ui.editRoutine);
      let saved;
      if (editing) {
        noteChange(editing, data.baseMin, data.minMin, 'edit');
        saved = Object.assign(editing, data);
      } else {
        saved = Object.assign({ id: uid('r') }, data, { createdAt: new Date().toISOString() });
        state.routines.push(saved);
      }
      if (commit()) {
        showStatus('info', editing ? q(saved.name) + ' 루틴을 고쳤어요.' : q(saved.name) + ' 루틴을 만들었어요.',
          anchorPhrase(saved) + ' → ' + saved.name + ', ' + goalText(saved) + '. 오늘 탭에서 시작할 수 있어요.');
      }
      resetRoutineForm();
      renderAll();
      if (dialog) closeEditDialog(); else $('rName').focus();
      if (!editing) openRoutine(saved.id);
    });
  }

  // ========== 고정 일정 (캘린더 탭) ==========
  function deleteBlock(id) {
    const b = findBlock(id);
    if (!b) return;
    const anchored = state.routines.filter((r) => r.anchor && r.anchor.type === 'block' && r.anchor.blockId === id);
    // 시작 신호가 사라진 루틴은 아무 때나 루틴(주 N회)으로. 상황 루틴이라 주 N회가 없었다면 주 3회
    anchored.forEach((r) => { r.anchor = null; if (!r.perWeek && !(Array.isArray(r.days) && r.days.length)) r.perWeek = 3; });
    state.blocks = state.blocks.filter((x) => x.id !== id);
    if (ui.editBlock === id) resetBlockForm();
    if (commit()) showStatus('info', q(b.name) + ' 고정 일정을 지웠어요.',
      anchored.length ? anchored.map((r) => q(r.name)).join(', ') + josa(anchored[anchored.length - 1].name, '은', '는') + ' 이제 아무 때나 루틴이에요. 루틴 탭에서 얼마나 자주 할지 확인해 주세요.' : '');
    renderAll();
    if (blocksOpen()) {
      selectBlock(state.blocks.length ? sortedBlocks()[0].id : 'new');
      const t = document.querySelector('#blocksList [aria-current="true"]') || $('bName');
      if (t) t.focus();
      return;
    }
    ($('btnNewBlock') || $('tab-calendar')).focus();
  }

  function checkedDays() {
    return [...document.querySelectorAll('input[name="bDay"]:checked')].map((el) => Number(el.value));
  }

  function resetBlockForm() {
    ui.editBlock = null;
    clearErrs($('blockForm'));
    $('bName').value = '';
    setBlockKind('수업');
    document.querySelectorAll('input[name="bDay"]').forEach((el) => { el.checked = false; });
    $('bStart').value = '';
    $('bEnd').value = '';
    $('bSubmit').textContent = '고정 일정 넣기';
    $('bDelete').hidden = true;
    $('bDeleteConfirm').hidden = true;
    $('bCancel').hidden = true;
  }

  function editBlock(id) { if (findBlock(id)) openBlocks(id); }

  function bindBlockForm() {
    $('bCancel').addEventListener('click', () => {
      if (blocksOpen()) { selectBlock(ui.blockSel); $('bName').focus(); return; } // 되돌리기
      if (dialog) closeEditDialog(); else resetBlockForm();
    });
    $('blocksClose').addEventListener('click', closeBlocks);
    $('ttClose').addEventListener('click', closeTimetable);
    $('ttDialog').addEventListener('close', () => { if (!$('ttDialog').open) closeTimetable(); }); // Esc
    $('blocksDialog').addEventListener('click', (ev) => { if (ev.target === $('blocksDialog')) closeBlocks(); });
    // Esc. 닫기 버튼은 바로 정리하고 close 이벤트는 늦게 올 수 있으니, 그 사이 다시 열었다면 건너뛴다
    $('blocksDialog').addEventListener('close', () => { if (!blocksOpen()) afterBlocksClosed(); });
    $('bDelete').addEventListener('click', () => {
      const b = findBlock(ui.editBlock);
      if (!b) return;
      const anchored = state.routines.filter((r) => r.anchor && r.anchor.type === 'block' && r.anchor.blockId === b.id);
      $('bDeleteText').textContent = q(b.name) + ' 고정 일정을 지울까요?' + (anchored.length
        ? ' 이걸 시작 신호로 쓰는 루틴(' + anchored.map((r) => r.name).join(', ') + ')은 아무 때나 루틴이 돼요.' : '');
      $('bDeleteConfirm').hidden = false;
      $('bDeleteNo').focus();
    });
    $('bDeleteNo').addEventListener('click', () => { $('bDeleteConfirm').hidden = true; $('bDelete').focus(); });
    $('bDeleteYes').addEventListener('click', () => {
      const id = ui.editBlock;
      closeEditDialog();
      deleteBlock(id);
    });
    ['bName', 'bStart', 'bEnd'].forEach((id) => $(id).addEventListener('input', () => { if ($(id).getAttribute('aria-invalid')) setErr(id, ''); }));
    document.querySelectorAll('input[name="bDay"]').forEach((el) => el.addEventListener('change', () => setErr('bDaysSet', '', 'bDaysErr')));

    $('blockForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      clearErrs($('blockForm'));
      const days = checkedDays();
      const errs = [setErr('bName', C.checkName($('bName').value))];
      errs.push(days.length ? null : setErr('bDaysSet', '요일을 하나 이상 골라 주세요', 'bDaysErr'));
      const range = C.checkTimeRange($('bStart').value, $('bEnd').value);
      if (range) errs.push(setErr(range.field === 'start' ? 'bStart' : 'bEnd', range.msg));
      if (focusFirst(errs)) return;

      const data = { name: $('bName').value.trim(), kind: blockKind(), days: days.sort(), start: $('bStart').value, end: $('bEnd').value };
      const editing = ui.editBlock && findBlock(ui.editBlock);
      const overlaps = C.findOverlaps(state.blocks, data, editing ? editing.id : null);
      let saved;
      if (editing) saved = Object.assign(editing, data);
      else { saved = Object.assign({ id: uid('b') }, data); state.blocks.push(saved); }
      if (commit()) {
        const warn = overlaps.length
          ? overlaps.slice(0, 2).map((o) => C.DAY_NAMES[o.day] + '요일 ' + q(o.block.name)).join(', ') + josa(overlaps[Math.min(overlaps.length, 2) - 1].block.name, '과', '와') + ' 시간이 겹쳐요. 맞는지 확인해 주세요.'
          : '오늘 탭의 빈 시간에 바로 반영돼요.';
        showStatus('info', editing ? q(saved.name) + ' 고정 일정을 고쳤어요.' : q(saved.name) + ' 고정 일정을 넣었어요.', warn);
      }
      renderAll();
      if (blocksOpen()) {
        selectBlock(saved.id);
        const t = document.querySelector('#blocksList [aria-current="true"]');
        if (t) t.focus();
        return;
      }
      resetBlockForm();
      if (dialog) closeEditDialog(); else $('bName').focus();
    });
  }

  function fillSettingsForm() {
    if ($('settingsForm').contains(document.activeElement)) return;
    $('sDayStart').value = state.settings.dayStart;
    $('sDayEnd').value = state.settings.dayEnd;
    $('sBuffer').value = String(state.settings.bufferMin);
    const off = C.holidayOff(state.settings);
    document.querySelectorAll('input[name="sHolidayOff"]').forEach((el) => { el.checked = off.includes(el.value); });
    document.querySelectorAll('input[name="sTimerShape"]').forEach((el) => { el.checked = el.value === (state.settings.timerShape || 'ring'); });
    $('sIntro').checked = state.settings.showIntro !== false;
  }
  function bindTimerShape() {
    document.querySelectorAll('input[name="sTimerShape"]').forEach((el) => el.addEventListener('change', () => {
      if (!el.checked) return;
      state.settings = Object.assign({}, state.settings, { timerShape: el.value });
      commit();
      $('timerShapeNote').textContent = '하는 중 시계를 ' + (el.value === 'petal' ? '꽃잎' : '원형') + '으로 바꿨어요.';
      $('ring').classList.toggle('petal', el.value === 'petal');
    }));
    $('sIntro').addEventListener('change', (ev) => {
      state.settings = Object.assign({}, state.settings, { showIntro: ev.target.checked });
      commit();
      $('introNote').textContent = ev.target.checked ? '다음에 앱을 열 때부터 인트로가 나와요.' : '이제 앱을 열면 바로 오늘 화면이 나와요.';
    });
  }

  function bindSettingsForm() {
    $('settingsForm').addEventListener('submit', (ev) => {
      ev.preventDefault();
      clearErrs($('settingsForm'));
      const errs = [];
      const range = C.checkSettings($('sDayStart').value, $('sDayEnd').value);
      if (range) errs.push(setErr(range.field === 'start' ? 'sDayStart' : 'sDayEnd', range.msg));
      const buf = $('sBuffer').value.trim();
      if (!/^\d+$/.test(buf) || Number(buf) > 30) errs.push(setErr('sBuffer', '0~30 사이의 분으로 적어 주세요'));
      if (focusFirst(errs)) return;
      state.settings = Object.assign({}, state.settings, {
        dayStart: $('sDayStart').value, dayEnd: $('sDayEnd').value, bufferMin: Number(buf),
        holidayOff: C.holidayOff(state.settings)
      });
      const over = C.rolloverMin(state.settings) > 0;
      if (commit()) showStatus('info', '하루 설정을 저장했어요.', state.settings.dayStart + '–' + state.settings.dayEnd + (over ? '(다음 날)' : '') +
        ', 전환 시간 ' + state.settings.bufferMin + '분' + (over ? '. 자정부터 ' + state.settings.dayEnd + '까지 한 일은 전날로 쳐요.' : ''));
      renderAll();
    });
  }

  // ========== 돌아보기: 이번 주 돌아보기 ==========
  /* 한 주의 루틴별 실천: 요일·주 N회 루틴은 한 날/목표, 상황 루틴은 상황이 생긴 날 중 한 날 */
  function weekStats(r, ws) {
    const we = C.addDays(ws, 7);
    // 루틴을 만들기 전 기간은 목표로 세지 않는다
    const made = C.startOfDay(new Date(Date.parse(r.createdAt) - shift() * 60000));
    if (made >= we) return { done: 0, target: 0, text: '–' };
    if (C.isSituation(r)) {
      const p = C.situationProgress(r, sitEnv(), ws, we);
      return { done: p.hit, target: p.occ, text: p.occ ? p.occ + '번 중 ' + p.hit + '번' : '상황 없음' };
    }
    const done = Object.keys(C.doneDays(state.records, r.id, ws, we, shift())).length;
    const target = weekTarget(r, ws);
    return { done: Math.min(done, target), target, text: done + '/' + target };
  }
  function weekRecords(ws) {
    const from = C.dayKey(ws), to = C.dayKey(C.addDays(ws, 6)), sh = shift();
    return state.records.filter((x) => { const k = C.logicalKey(x.startedAt, sh); return k >= from && k <= to; });
  }
  function weekTitle(ws) {
    const we = C.addDays(ws, 6);
    return (ws.getMonth() + 1) + '월 ' + ws.getDate() + '일 – ' + (we.getMonth() !== ws.getMonth() ? (we.getMonth() + 1) + '월 ' : '') + we.getDate() + '일';
  }

  function renderReview() {
    const box = $('reviewDyn');
    if (!state.records.length && !state.routines.length) {
      box.replaceChildren(h('h2', { class: 'sr-only', tabindex: '-1' }, '돌아보기'),
        emptyBox('아직 기록이 없어요.', '오늘 탭에서 루틴이나 다른 활동을 시작해 보세요. 끝내면 여기에 쌓여요.',
          h('button', { type: 'button', class: 'btn', onclick: () => switchTab('today', 'todayH') }, '오늘 탭으로')));
      return;
    }
    const thisWeek = C.startOfWeek(nowL().day);
    if (!ui.revWeek || ui.revWeek > thisWeek) ui.revWeek = thisWeek;
    const ws = ui.revWeek, prevWs = C.addDays(ws, -7);
    const isNow = C.dayKey(ws) === C.dayKey(thisWeek);
    const move = (n) => { ui.revWeek = C.addDays(ws, 7 * n); renderReview(); const b = $(n < 0 ? 'revPrev' : 'revNext'); if (b && !b.disabled) b.focus(); else $('revTitle').focus(); };

    const head = h('div', { class: 'rv-head' },
      h('button', { type: 'button', class: 'icon-btn', id: 'revPrev', 'aria-label': '지난주', onclick: () => move(-1) }, svgIcon(ICON_BACK, 18)),
      h('div', null, h('h2', { id: 'revTitle', tabindex: '-1' }, isNow ? '이번 주 돌아보기' : weekTitle(ws) + ' 돌아보기'), h('p', { class: 'sub' }, weekTitle(ws))),
      h('button', { type: 'button', class: 'icon-btn', id: 'revNext', 'aria-label': '다음 주', disabled: isNow, onclick: () => move(1) }, svgIcon(ICON_NEXT, 18)));

    // 위의 숫자 칸 (지난주와 나란히, 판단하는 말 없이)
    const sum = (w) => state.routines.reduce((a, r) => { const s = weekStats(r, w); return { done: a.done + s.done, target: a.target + s.target }; }, { done: 0, target: 0 });
    const cur = sum(ws), prev = sum(prevWs);
    const recs = weekRecords(ws), prevRecs = weekRecords(prevWs);
    const routineMin = (list) => list.filter((x) => x.kind === 'routine').reduce((a, x) => a + x.actualMin, 0);
    const tasks = recs.filter((x) => x.kind === 'task');
    const taskRatio = tasks.length ? C.ratioOf(tasks).ratio : null;
    const streaks = state.routines.map((r) => ({ r, st: C.streak(r, sitEnv()) })).sort((a, b) => b.st.current - a.st.current);
    const top = streaks[0];
    const tile = (label, value, note, accent) => h('div', { class: 'card kpi' + (accent ? ' ' + accent : '') },
      h('span', { class: 'sub' }, label), h('b', null, value), note ? h('span', { class: 'sub kpi-note' }, note) : null);
    const tiles = h('div', { class: 'kpis' },
      tile('루틴 실천', cur.done + ' / ' + cur.target + '번', '지난주 ' + prev.done + ' / ' + prev.target + '번'),
      tile('루틴에 쓴 시간', C.fmtDuration(routineMin(recs)) || '0분', '지난주 ' + (C.fmtDuration(routineMin(prevRecs)) || '0분')),
      tile('다른 활동 · 예상 대비', taskRatio != null ? taskRatio.toFixed(1) + '배' : '–', tasks.length ? '기록 ' + tasks.length + '개' : '이 주에는 기록이 없어요'),
      isNow && top && top.st.current
        ? tile(h('span', { class: 'tile-ic' }, stageIcon(top.st.current, 14), '가장 긴 연속'), top.st.current + top.st.unit, top.r.name, 'accent ' + rc(top.r))
        : tile('기록한 날', new Set(recs.map((x) => C.logicalKey(x.startedAt, shift()))).size + '일', '7일 중'));

    // 루틴별 표
    const table = state.routines.length ? h('section', { class: 'card', 'aria-labelledby': 'byRoutineH' },
      h('h3', { id: 'byRoutineH' }, '루틴별'),
      h('table', { class: 'rv-table' },
        h('thead', null, h('tr', null, h('th', { scope: 'col' }, '루틴'), h('th', { scope: 'col' }, isNow ? '이번 주' : '그 주'), h('th', { scope: 'col' }, '횟수'),
          h('th', { scope: 'col' }, '지난주'), isNow ? h('th', { scope: 'col' }, '연속') : null)),
        h('tbody', null, state.routines.map((r) => {
          const s = weekStats(r, ws), p = weekStats(r, prevWs);
          const st = streaks.find((x) => x.r.id === r.id).st;
          return h('tr', { class: rc(r) },
            h('th', { scope: 'row' }, h('span', { class: 'rc-dot', 'aria-hidden': 'true' }), ' ',
              h('button', { type: 'button', class: 'name-link', onclick: () => openRoutine(r.id) }, r.name)),
            h('td', null, weekStrip(r, ws)),
            h('td', null, h('b', null, s.text)),
            h('td', { class: 'sub' }, p.text),
            isNow ? h('td', null, streakPill(r, st) || '–') : null);
        })))) : null;

    box.replaceChildren(h('h2', { class: 'sr-only' }, '돌아보기'), head, tiles,
      h('div', { class: 'cols rv-cols' },
        h('div', { class: 'col-main' }, gapSection(), table, weekTasks(tasks)),
        h('aside', { class: 'col-side', 'aria-label': '루티의 제안' }, suggestionSection())));
  }

  /* 배율 → "+20%" / "−10%" / "예상대로" */
  function pctText(v) {
    const p = Math.round((v - 1) * 100);
    if (Math.abs(p) < 5) return '예상대로';
    return (p > 0 ? '+' : '−') + Math.abs(p) + '%';
  }

  /* 가운데 절반 범위: "대부분 −8% ~ +20%" (둘 다 ±5% 안이면 "대부분 예상과 비슷") */
  function rangeText(b) {
    const a = pctText(b.q1), c = pctText(b.q3);
    return a === '예상대로' && c === '예상대로' ? '대부분 예상과 비슷' : '대부분 ' + a + ' ~ ' + c;
  }

  /* 예상과 실제: 활동마다 한 줄, 가운데(예상대로)에서 좌우로 뻗는 막대. 오른쪽 = 예상보다 오래, 왼쪽 = 빨리.
   * 루틴은 루틴 하나(마지막으로 시간을 바꾼 뒤), 다른 활동은 카테고리 하나. 값은 보정과 같은 최근 10번 기준 */
  function gapSection() {
    const acts = C.activityStats(state.records, state.routines).filter((a) => a.recs.length);
    const sec = h('section', { class: 'card gap-card', 'aria-labelledby': 'gapH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'gapH', class: 'with-help' }, '예상과 실제', helpBtn())));
    if (ui.gapHelp) sec.append(gapHelp());
    const ready = acts.filter((a) => a.box && a.box.n >= C.CALIBRATE_FROM);
    if (!ready.length) { sec.append(h('p', { class: 'sub' }, '한 활동에 기록이 3개 이상 쌓이면 예상과 실제가 얼마나 다른지 보여 드려요.')); return sec; }
    // 막대 길이는 배율의 로그 (2배 늦음과 절반 만에 끝남이 같은 길이). 가장 긴 막대에 맞추되 최소 ±50%
    const span = Math.max(Math.log(1.5), ...ready.map((a) => Math.abs(Math.log(a.box.med))));
    const len = (v) => Math.min(50, Math.abs(Math.log(v)) / span * 50);

    const rows = acts.map((a) => {
      const r = a.kind === 'routine' ? findRoutine(a.id) : null;
      const b = a.box;
      const enough = b && b.n >= C.CALIBRATE_FROM;
      const open = a.kind === 'category' && ui.gapOpen === a.id;
      const est = C.median(a.recs.slice(-C.RECENT).map((x) => x.estimateMin));
      const label = h('button', {
        type: 'button', class: 'bx-name ' + (r ? rc(r) : 'task'), 'aria-expanded': a.kind === 'category' ? String(open) : null, 'data-id': a.id,
        onclick: () => {
          if (r) { openRoutine(r.id); return; }
          ui.gapOpen = open ? null : a.id;
          renderReview();
          const again = [...document.querySelectorAll('.bx-name')].find((el) => el.dataset.id === a.id);
          if (again) again.focus();
        }
      }, h('span', { class: 'rc-dot', 'aria-hidden': 'true' }), h('span', null, a.name), a.kind === 'category' ? h('span', { class: 'sub' }, ' 다른 활동') : null);
      const track = h('div', { class: 'bx-track', 'aria-hidden': 'true' }, h('i', { class: 'bx-one' }));
      if (enough) {
        const w = len(b.med), right = b.med >= 1;
        track.append(h('i', { class: 'bx-bar ' + (r ? rc(r) : 'task') + (right ? '' : ' left'), style: (right ? 'left:50%' : 'right:50%') + ';width:' + w + '%' }));
      }
      const detail = enough
        ? (r ? '기본 ' + r.baseMin + '분' : '예상 보통 ' + Math.round(est) + '분') + ' → 실제 보통 ' + Math.round(est * b.med) + '분' +
          (b.n >= 5 ? ' · ' + rangeText(b) : '') + ' (기록 ' + a.recs.length + '개)'
        : '기록 ' + b.n + '개 · 3개부터 보여 드려요';
      const row = h('li', { class: 'bx-row' },
        label, track,
        h('span', { class: 'bx-val' }, enough ? h('b', null, pctText(b.med)) : '–'),
        h('span', { class: 'bx-sub' }, detail));
      if (open) row.append(categoryDetail(a));
      return row;
    });

    sec.append(
      h('div', { class: 'bx-axis bx-dir', 'aria-hidden': 'true' }, h('span'), h('div', null, h('span', null, '← 예상보다 빨리'), h('span', null, '예상대로'), h('span', null, '예상보다 오래 →')), h('span')),
      h('ul', { class: 'plain bx-list' }, rows));
    const bt = C.backtest(state.records, state.routines);
    if (bt) sec.append(btLine(bt, '전체'));
    return sec;
  }

  /* 예상과 실제 안내: 물음표를 누르면 펼친다 */
  function helpBtn() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24'); svg.setAttribute('width', '18'); svg.setAttribute('height', '18'); svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('fill', 'none'); svg.setAttribute('stroke', 'currentColor'); svg.setAttribute('stroke-width', '1.8'); svg.setAttribute('stroke-linecap', 'round');
    ['M9.5 9.3a2.6 2.6 0 0 1 5 .9c0 1.8-2.5 2.3-2.5 3.8', 'M12 17.2h.01'].forEach((d) => { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); svg.append(p); });
    const c = document.createElementNS(NS, 'circle'); c.setAttribute('cx', '12'); c.setAttribute('cy', '12'); c.setAttribute('r', '9.5'); svg.prepend(c);
    return h('button', {
      type: 'button', class: 'help-btn', id: 'gapHelpBtn', 'aria-label': '예상과 실제 읽는 법', 'aria-expanded': String(!!ui.gapHelp), 'aria-controls': 'gapHelp',
      onclick: () => { ui.gapHelp = !ui.gapHelp; renderReview(); $('gapHelpBtn').focus(); }
    }, svg);
  }
  function gapHelp() {
    const stopped = state.records.filter((rec) => !C.finished(rec)).length;
    return h('div', { class: 'help-box', id: 'gapHelp' },
      h('ul', null,
        h('li', null, '활동마다 실제 시간이 예상과 얼마나 달랐는지예요. 가운데 선이 예상대로이고, 오른쪽으로 뻗으면 예상보다 오래, 왼쪽이면 빨리 끝난 거예요.'),
        h('li', null, '최근 ' + C.RECENT + '번 기록의 가운데 값이에요. 앱은 이 숫자로 다음 예상을 보정해요 (기록 3개부터).'),
        h('li', null, '루틴은 기본 시간이 예상이고, 시간을 바꿨다면 바꾼 뒤 기록만 써요. 다른 활동은 카테고리마다 묶어요.'),
        h('li', null, '최소 시간 전에 끝낸 기록과 그만둔 일은 빼요' + (stopped ? ' (그만둔 일 ' + stopped + '개)' : '') + '.'),
        h('li', null, '루틴을 누르면 루틴 상세, 다른 활동을 누르면 예상–실제 그림이 펼쳐져요. 그림의 점 하나가 기록 하나이고, 대각선보다 위면 예상보다 오래 걸린 거예요.'),
        h('li', null, '앱 보정이 도움이 됐나: 기록마다 그 이전 기록만으로 앱 예상을 다시 계산해서, 내 예상과 어느 쪽이 실제에 가까웠는지 비교해요.')));
  }

  /* 앱 보정 효과 한 줄 */
  function btLine(bt, scope) {
    return h('div', { class: 'bt' },
      h('span', { class: 'label' }, '앱 보정이 도움이 됐나' + (scope ? ' · ' + scope : '')),
      h('p', null, '내 예상대로였다면 보통 ', h('b', null, Math.round(bt.mine * 100) + '%'), ' 빗나갔고, 앱 예상은 ', h('b', null, Math.round(bt.app * 100) + '%'), ' 빗나갔어요 (기록 ' + bt.n + '개).'));
  }

  /* 다른 활동 카테고리 하나: 매번 예상이 다르니 예상(가로)·실제(세로) 산점도로 */
  function categoryDetail(a) {
    const recs = a.recs;
    const box = h('div', { class: 'bx-detail' });
    const lo = 5, hi = Math.max(60, ...recs.map((v) => Math.max(v.estimateMin, v.actualMin)));
    const W = 300, H = 200, P = 30;
    const sx = (v) => P + (Math.log(Math.max(lo, v)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * (W - P - 8);
    const sy = (v) => H - P - (Math.log(Math.max(lo, v)) - Math.log(lo)) / (Math.log(hi) - Math.log(lo)) * (H - P - 8);
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs, text) => { const n = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); if (text != null) n.textContent = text; return n; };
    const above = recs.filter((v) => v.actualMin > v.estimateMin).length;
    const svg = el('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'scatter', role: 'img',
      'aria-label': q(a.name) + ' 예상과 실제 산점도. 기록 ' + recs.length + '개 중 ' + above + '개가 예상보다 오래 걸렸어요.' });
    [10, 30, 60, 120, 240, 480].filter((t) => t >= lo && t <= hi).forEach((t) => {
      const lab = t >= 60 ? (t / 60) + '시간' : t + '분';
      svg.append(el('line', { x1: sx(t), x2: sx(t), y1: 8, y2: H - P, class: 'sc-grid' }), el('line', { x1: P, x2: W - 8, y1: sy(t), y2: sy(t), class: 'sc-grid' }),
        el('text', { x: sx(t), y: H - P + 14, 'text-anchor': 'middle', class: 'sc-tick' }, lab),
        el('text', { x: P - 4, y: sy(t) + 3, 'text-anchor': 'end', class: 'sc-tick' }, lab));
    });
    svg.append(el('line', { x1: sx(lo), y1: sy(lo), x2: sx(hi), y2: sy(hi), class: 'sc-diag' }),
      el('text', { x: W - 8, y: H - 4, 'text-anchor': 'end', class: 'sc-axis' }, '예상 →'),
      el('text', { x: P + 4, y: 12, class: 'sc-axis' }, '↑ 실제'));
    recs.forEach((v) => {
      const c = el('circle', { cx: sx(v.estimateMin), cy: sy(v.actualMin), r: 4, class: 'sc-dot task' });
      c.append(el('title', {}, v.name + ' · 예상 ' + v.estimateMin + '분 → 실제 ' + v.actualMin + '분'));
      svg.append(c);
    });
    box.append(svg);
    const bt = C.backtest(state.records, state.routines, (rec) => !rec.routineId && rec.category === a.id);
    if (bt) box.append(btLine(bt, a.name));
    return box;
  }

  /* 그 주의 다른 활동 (루틴 기록은 루틴 상세에서 고친다) */
  function weekTasks(list) {
    const sec = h('section', { class: 'card', 'aria-labelledby': 'weekTaskH' },
      h('div', { class: 'section-head' }, h('h3', { id: 'weekTaskH' }, '다른 활동'), h('span', { class: 'sub num' }, list.length + '개')));
    if (!list.length) { sec.append(h('p', { class: 'sub' }, '이 주에는 다른 활동 기록이 없어요.')); return sec; }
    sec.append(h('ul', { class: 'plain', id: 'recordList' }, list.slice().sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt)).map((r) => {
      const li = h('li', { class: 'rec', id: 'rec-' + r.id },
        h('span', { class: 'rec-name' }, r.name),
        h('span', { class: 'rec-times' }, r.estimateMin + '→' + r.actualMin + '분'),
        h('span', { class: 'rec-meta' }, r.category + ' · ' + dateText(r.startedAt) + ' ' + clockText(r.startedAt),
          r.source === 'manual' ? h('span', { class: 'tag' }, '직접 입력') : null, !C.finished(r) ? h('span', { class: 'tag' }, '그만둠') : null, stepsTag(r)),
        h('span', { class: 'rec-del' }, pencilBtn(q(r.name) + ' ' + dateText(r.startedAt) + ' 기록 고치기', () => (ui.editRecord === r.id ? closeRecordEdit(r.id) : openRecordEdit(r.id, 'review')), 'edit')));
      if (ui.editRecord === r.id && ui.editWhere === 'review') li.append(recordEditForm(r, null));
      return li;
    })));
    return sec;
  }

  // ---------- 규칙 다듬기 제안 (루티) ----------
  /* 루티: 제안을 건네는 동그란 캐릭터 (임시 디자인) */
  function rutiFace(size) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => { const n = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); return n; };
    const svg = el('svg', { viewBox: '0 0 40 40', width: String(size || 40), height: String(size || 40), 'aria-hidden': 'true', class: 'ruti' });
    svg.append(
      el('circle', { cx: '20', cy: '21', r: '17', fill: 'var(--teal-mid)' }),
      el('circle', { cx: '14', cy: '19', r: '2.2', fill: 'var(--ink)' }),
      el('circle', { cx: '26', cy: '19', r: '2.2', fill: 'var(--ink)' }),
      el('path', { d: 'M14 26 Q20 31 26 26', fill: 'none', stroke: 'var(--ink)', 'stroke-width': '2', 'stroke-linecap': 'round' }),
      el('circle', { cx: '11', cy: '24', r: '2', fill: 'var(--cream)', opacity: '0.9' }),
      el('circle', { cx: '29', cy: '24', r: '2', fill: 'var(--cream)', opacity: '0.9' }));
    return svg;
  }

  function activeSuggestions() {
    const dismissed = state.dismissed || [];
    return C.suggestions(state.records, state.routines, new Date(), shift(), sitEnv())
      .filter((s) => !dismissed.includes(s.key) && findRoutine(s.routineId));
  }
  function actionable(list) { return list.filter((s) => s.kind !== 'steady'); }

  /* 제안 하나를 문장·버튼·근거로 */
  function suggestionView(s) {
    const r = findRoutine(s.routineId);
    const v = { text: '', apply: null, edit: false, why: '' };
    if (s.kind === 'perWeek') {
      v.text = q(r.name) + josa(r.name, '은', '는') + ' 지난 2주 동안 ' + perWeekText(s.from) + ' 목표에 ' + s.counts.join('·') + '번 했어요. ' + perWeekText(s.to) + '로 낮춰 볼까요?';
      v.apply = perWeekText(s.to) + '로 바꾸기';
      v.why = '주 몇 번 루틴이 지난 2주 연속 목표를 못 채우고, 2주 평균(' + C.round1((s.counts[0] + s.counts[1]) / 2) + '번)이 목표보다 1번 이상 적을 때 제안해요. 평균을 반올림한 횟수예요.';
    } else if (s.kind === 'baseMin') {
      const last5 = state.records.filter((x) => x.routineId === r.id && x.version !== 'min')
        .sort((a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt)).slice(-5).map((x) => x.actualMin);
      v.text = q(r.name) + ' 기본 시간은 ' + s.from + '분인데, 최근에는 보통 ' + Math.round(s.median) + '분 걸렸어요. 기본을 ' + s.to + '분으로 바꿔 볼까요?';
      v.apply = '기본 ' + s.to + '분으로 바꾸기';
      v.why = '기본 버전 기록이 5개 이상이고, 최근 5번의 중앙값이 기본 시간과 20% 이상, 5분 이상 다를 때 제안해요. 최근 5번: ' +
        last5.join('·') + '분 → 중앙값 ' + Math.round(s.median) + '분을 5분 단위로 맞췄어요.';
    } else if (s.kind === 'dropDay') {
      const stats = C.dayStats(state.records, r, new Date(), shift());
      v.text = q(r.name) + josa(r.name, '은', '는') + ' 지난 4주 동안 ' + C.DAY_NAMES[s.day] + '요일에 ' + s.total + '번 중 ' + s.done + '번 했어요. ' +
        C.DAY_NAMES[s.day] + '요일을 빼고 ' + daysGoal(s.to) + '로 해 볼까요?';
      v.apply = C.DAY_NAMES[s.day] + '요일 빼기';
      v.why = '요일을 정한 루틴에서, 지난 4주 동안 4번 중 1번 이하로 한 요일이 있을 때 제안해요 (요일이 2개 이상일 때만). 요일별: ' +
        stats.map((x) => C.DAY_NAMES[x.day] + ' ' + x.done + '/' + x.total).join(' · ');
    } else if (s.kind === 'situationLow') {
      const lead = q(r.name) + josa(r.name, '은', '는') + ' 지난 4주 동안 상황이 ' + s.occ + '번 생겼는데 ' + s.hit + '번 했어요 (' + anchorPhrase(r) + '). ';
      if (s.to) {
        v.text = lead + '최소 시간을 ' + s.from + '분에서 ' + s.to + '분으로 줄여 볼까요?';
        v.apply = '최소 ' + s.to + '분으로 줄이기';
      } else {
        v.text = lead + '시작 신호를 바꿔 보는 건 어때요?';
        v.edit = true;
      }
      v.why = '상황 루틴의 지난 4주 실천이 절반보다 적을 때(상황이 4번 이상 있었을 때) 제안해요. 최소 시간이 5분보다 길면 절반으로 줄이자고, 이미 짧으면 시작 신호를 바꿔 보자고 해요.';
    } else {
      v.text = q(r.name) + josa(r.name, '은', '는') + ' 지난 4주 내내 목표를 채웠어요.';
      v.why = '주 몇 번 루틴이 지난 4주 모두 목표를 채웠을 때 알려 드려요. 횟수를 늘리자고는 하지 않아요.';
    }
    return v;
  }

  /* 오늘 탭 날짜 옆 칩: 누르면 제안 창 */
  function reviewBanner() {
    const n = actionable(activeSuggestions()).length;
    if (!n) return null;
    return h('button', { type: 'button', class: 'ruti-ask', onclick: (ev) => openSuggestions(ev.currentTarget), 'aria-label': '루티의 제안 ' + n + '개 보기' },
      h('span', { class: 'ruti-bubble', 'aria-hidden': 'true' }, h('span', { class: 'lbl' }, '루티의 제안'), h('b', { class: 'num' }, String(n))),
      rutiFace(44));
  }

  /* 돌아보기 맨 위: 펼치지 않고 "루티가 제안 N개를 가져왔어요"만 */
  function suggestionSection() {
    const list = activeSuggestions();
    if (!list.length) return null;
    const n = actionable(list).length;
    return h('section', { class: 'ruti-card', 'aria-labelledby': 'suggestH' },
      rutiFace(44),
      h('div', { class: 'ruti-main' },
        h('h3', { id: 'suggestH', tabindex: '-1' }, n ? '루티가 규칙을 다듬을 제안 ' + n + '개를 가져왔어요' : '루티가 전할 소식이 있어요'),
),
      h('button', { type: 'button', class: 'btn small primary', onclick: (ev) => openSuggestions(ev.currentTarget) }, n ? '제안 보기' : '보기'));
  }

  function openSuggestions(opener) {
    ui.suggestReturn = opener || null;
    renderSuggestList();
    const dlg = $('suggestDialog');
    if (typeof dlg.showModal === 'function') dlg.showModal(); else dlg.setAttribute('open', '');
    const first = $('suggestBody').querySelector('button');
    (first || $('suggestClose')).focus();
  }
  function closeSuggestions() {
    const dlg = $('suggestDialog');
    if (dlg.open) { if (dlg.close) dlg.close(); else dlg.removeAttribute('open'); }
  }
  function renderSuggestList() {
    const list = activeSuggestions();
    const body = $('suggestBody');
    if (!list.length) {
      body.replaceChildren(h('p', { class: 'sub' }, '지금은 제안할 게 없어요. 기록이 쌓이면 다시 살펴볼게요.'));
      return;
    }
    body.replaceChildren(h('ul', { class: 'suggest-list' }, list.map((s) => {
      const v = suggestionView(s);
      return h('li', { class: 'suggest' },
        h('p', null, v.text),
        h('details', { class: 'why' }, h('summary', null, '왜 이 제안이에요?'), h('p', null, v.why)),
        h('div', { class: 'row' },
          v.apply ? h('button', { type: 'button', class: 'btn small primary', onclick: () => applySuggestion(s) }, v.apply) : null,
          v.edit ? h('button', {
            type: 'button', class: 'btn small primary',
            onclick: () => { dismissSuggestion(s.key); commit(); closeSuggestions(); openRoutine(s.routineId); editRoutine(s.routineId); }
          }, '루틴 고치기') : null,
          h('button', { type: 'button', class: 'btn small ghost', onclick: () => { dismissSuggestion(s.key); commit(); afterSuggestion(); } },
            v.apply || v.edit ? '이번 주는 넘어가기' : '확인')));
    })));
  }
  function afterSuggestion() {
    renderAll();
    if (!$('suggestDialog').open) { const t = $('rdTitle') || $('tab-' + ui.tab); if (t) t.focus(); return; }
    renderSuggestList();
    const first = $('suggestBody').querySelector('button');
    (first || $('suggestClose')).focus();
  }

  function dismissSuggestion(key) {
    const week = key.split('|')[0];
    state.dismissed = (state.dismissed || []).filter((k) => k.startsWith(week + '|')).concat(key);
  }

  function applySuggestion(s) {
    const r = findRoutine(s.routineId);
    if (!r) return;
    let done = '';
    if (s.kind === 'perWeek') { r.perWeek = s.to; done = perWeekText(s.to) + '로'; }
    if (s.kind === 'baseMin') { noteChange(r, s.to, r.minMin, 'ruti'); r.baseMin = s.to; done = '기본 ' + s.to + '분으로'; }
    if (s.kind === 'dropDay') { r.days = s.to; done = daysGoal(s.to) + '로'; }
    if (s.kind === 'situationLow' && s.to) { noteChange(r, r.baseMin, s.to, 'ruti'); r.minMin = s.to; done = '최소 ' + s.to + '분으로'; }
    dismissSuggestion(s.key);
    if (commit()) showStatus('info', q(r.name) + ' 루틴을 ' + done + ' 바꿨어요.', '되돌리려면 루틴 탭에서 연필을 눌러 고치면 돼요.');
    afterSuggestion();
  }

  function bindSuggestions() {
    $('suggestTitle').prepend(rutiFace(28));
    $('suggestClose').addEventListener('click', closeSuggestions);
    $('suggestDialog').addEventListener('click', (ev) => { if (ev.target === $('suggestDialog')) closeSuggestions(); });
    $('suggestDialog').addEventListener('close', () => {
      const t = ui.suggestReturn;
      if (t && document.contains(t)) t.focus();
      else { const h3 = $('suggestH'); if (h3) h3.focus(); }
    });
  }

  function recordItem(id) { return $((ui.editWhere === 'detail' ? 'rrec-' : 'rec-') + id); }
  function focusRecordBtn(id) {
    const li = recordItem(id);
    const btn = li && li.querySelector('.edit');
    if (btn) btn.focus();
  }
  function openRecordEdit(id, where) {
    ui.editRecord = id;
    ui.editWhere = where || 'review';
    renderReview();
    renderRoutines();
    const li = recordItem(id);
    const first = li && li.querySelector('form input');
    if (first) first.focus();
  }
  function closeRecordEdit(id) {
    ui.editRecord = null;
    renderReview();
    renderRoutines();
    focusRecordBtn(id);
  }

  /* 기록 고치기: 실제 시간, 예상 시간, (분량을 세는 루틴이면) 분량 */
  function recordEditForm(r, routine) {
    const counts = !!(routine && routine.measure.type === 'count');
    const form = h('form', { class: 'panel rec-edit', novalidate: true },
      h('div', { class: 'grid2' },
        h('div', { class: 'field' },
          h('label', { for: 'eStart' }, '시작 시각'),
          h('input', { id: 'eStart', type: 'time', value: clockText(r.startedAt), 'aria-describedby': 'eStartErr' }),
          h('p', { class: 'err', id: 'eStartErr' })),
        h('div', { class: 'field' },
          h('label', { for: 'eAct' }, '실제 시간 (분)'),
          h('input', { id: 'eAct', inputmode: 'numeric', autocomplete: 'off', value: String(r.actualMin), 'aria-describedby': 'eActErr' }),
          h('p', { class: 'err', id: 'eActErr' }))),
      h('div', { class: 'grid2' },
        h('div', { class: 'field' },
          h('span', { class: 'field-label' }, '예상 시간'),
          h('p', { class: 'locked' }, r.estimateMin + '분', h('span', { class: 'sub' }, ' · 시작할 때 정한 값이라 고치지 않아요')))),
      counts ? h('div', { class: 'field' },
        h('label', { for: 'eAmt' }, '분량 (' + routine.measure.unit + ', 모르면 비워 두세요)'),
        h('input', { id: 'eAmt', inputmode: 'numeric', autocomplete: 'off', value: r.amount ? String(r.amount) : '', 'aria-describedby': 'eAmtErr' }),
        h('p', { class: 'err', id: 'eAmtErr' })) : null,
      h('div', { class: 'row' },
        h('button', { type: 'submit', class: 'btn primary small' }, '고친 내용 저장'),
        h('button', { type: 'button', class: 'btn ghost small', onclick: () => closeRecordEdit(r.id) }, '취소'),
        h('button', { type: 'button', class: 'btn small danger push-right', onclick: () => deleteRecord(r.id) }, '기록 지우기')));
    form.addEventListener('submit', (ev) => {
      ev.preventDefault();
      clearErrs(form);
      const errs = [setErr('eStart', isNaN(C.toMin($('eStart').value)) ? '시작 시각을 골라 주세요' : ''),
        setErr('eAct', C.checkMinutes($('eAct').value))];
      if (counts && $('eAmt').value.trim() !== '') errs.push(setErr('eAmt', C.checkAmount($('eAmt').value)));
      if (focusFirst(errs)) return;
      r.actualMin = Number($('eAct').value);
      if (counts) r.amount = $('eAmt').value.trim() ? Number($('eAmt').value) : null;
      // 시작 시각: 앱 안의 같은 날에서 시각만 바꾼다 (하루 끝이 자정을 넘으면 그 전 시각은 다음 날 새벽)
      const sh = shift();
      const day = C.startOfDay(new Date(Date.parse(r.startedAt) - sh * 60000));
      let m = C.toMin($('eStart').value);
      if (m < sh) m += 1440;
      r.startedAt = C.atMinutes(day, m).toISOString();
      r.endedAt = new Date(Date.parse(r.startedAt) + r.actualMin * 60000).toISOString();
      r.edited = true;
      ui.editRecord = null;
      if (commit()) showStatus('info', q(r.name) + ' 기록을 고쳤어요.', clockText(r.startedAt) + ' 시작 · 예상 ' + r.estimateMin + '분 → 실제 ' + r.actualMin + '분');
      renderAll();
      focusRecordBtn(r.id);
    });
    return form;
  }

  /* 지우고 나서 상태 안내의 "되돌리기"로 바로 되살릴 수 있다 */
  function deleteRecord(id) {
    const idx = [...document.querySelectorAll('#recordList > li')].findIndex((li) => li.id === 'rec-' + id);
    const at = state.records.findIndex((r) => r.id === id);
    if (at === -1) return;
    const rec = state.records[at];
    state.records.splice(at, 1);
    if (ui.editRecord === id) ui.editRecord = null;
    if (commit()) {
      showStatus('info', q(rec.name) + ' 기록을 지웠어요.', dateText(rec.startedAt) + ' · ' + rec.actualMin + '분', {
        label: '되돌리기',
        onclick: () => {
          if (state.records.some((r) => r.id === rec.id)) return;
          state.records.splice(Math.min(at, state.records.length), 0, rec);
          if (commit()) showStatus('info', q(rec.name) + ' 기록을 되돌렸어요.');
          renderAll();
          const btn = document.querySelector('#rec-' + CSS.escape(rec.id) + ' .edit');
          if (btn) btn.focus();
        }
      });
    }
    renderAll();
    if (ui.tab === 'routines') { const t = $('rdRecH') || $('rdTitle'); if (t) { t.tabIndex = -1; t.focus(); } return; }
    const after = [...document.querySelectorAll('#recordList .rec-del .edit')];
    const target = after[Math.max(0, Math.min(idx, after.length - 1))];
    if (target) target.focus(); else { const t = $('tab-review'); if (t) t.focus(); }
  }

  // ---------- 내보내기·가져오기·전체 삭제·예시 ----------
  function countsText(d) {
    return '고정 일정 ' + d.blocks.length + '개, 루틴 ' + d.routines.length + '개, 기록 ' + d.records.length + '개';
  }

  function bindData() {
    $('btnExport').addEventListener('click', () => {
      try {
        const name = 'routinemaker-' + C.dayKey(new Date()) + '.json';
        const url = URL.createObjectURL(new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' }));
        const a = h('a', { href: url, download: name });
        document.body.append(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 2000);
        showStatus('info', '기록을 파일로 내보냈어요.', name + ' · 다운로드 폴더를 확인해 주세요.');
      } catch (e) {
        showStatus('error', '파일을 만들지 못했어요.', '브라우저가 다운로드를 막고 있을 수 있어요. 다른 브라우저에서 다시 시도해 주세요.');
      }
    });

    // 설정의 긴 설명은 ? 를 눌러 펼친다
    document.querySelectorAll('.sec-help').forEach((b) => b.addEventListener('click', () => {
      const t = $(b.getAttribute('aria-controls'));
      const open = b.getAttribute('aria-expanded') !== 'true';
      b.setAttribute('aria-expanded', String(open));
      b.setAttribute('aria-label', b.getAttribute('aria-label').replace(open ? /보기$/ : /접기$/, open ? '접기' : '보기'));
      if (t) t.hidden = !open;
    }));
    $('btnIcsExport').addEventListener('click', () => {
      const res = C.buildIcs(state.routines, new Date(), shift());
      const sk = res.skipped, skipN = sk.noTime + sk.noDays;
      if (!res.count) {
        showStatus('error', '내보낼 루틴이 없어요.', state.routines.length ? '요일과 시각이 정해진 시각 루틴만 내보낼 수 있어요. 지금 루틴 ' + state.routines.length + '개는 상황·아무 때나·주 몇 번 루틴이에요.' : '먼저 루틴을 만들어 주세요.');
        return;
      }
      try {
        const name = 'routinemaker-routines-' + C.dayKey(new Date()) + '.ics';
        downloadIcs(res.text, name);
        showStatus('info', '루틴 ' + res.count + '개를 캘린더 파일로 내보냈어요.', name + ' · 캘린더 앱의 가져오기에서 이 파일을 고르면 돼요.' + (skipN ? ' 시각이 없는 루틴 ' + skipN + '개는 뺐어요.' : ''));
      } catch (e) {
        showStatus('error', '파일을 만들지 못했어요.', '브라우저가 다운로드를 막고 있을 수 있어요. 다른 브라우저에서 다시 시도해 주세요.');
      }
    });

    $('btnImport').addEventListener('click', () => $('fileImport').click());
    $('fileImport').addEventListener('change', (ev) => {
      const file = ev.target.files && ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      showStatus('info loading', '기록을 불러오는 중이에요');
      const reader = new FileReader();
      reader.onload = () => {
        const res = S.parseImport(String(reader.result));
        if (!res.ok) {
          showStatus('error', '이 앱에서 내보낸 파일만 가져올 수 있어요.', '기존 기록은 그대로예요. 내보내기로 만든 .json 파일을 골라 주세요.');
          $('btnImport').focus();
          return;
        }
        if (hasAnyData()) {
          ui.pendingImport = res.data;
          $('importConfirmText').textContent = '가져오면 지금 데이터(' + countsText(state) + ')가 파일 내용(' + countsText(res.data) + ')으로 바뀌어요. 지금 데이터가 필요하면 먼저 내보내 두세요.';
          $('importConfirm').hidden = false;
          clearStatus();
          $('btnImportNo').focus();
        } else applyImport(res.data);
      };
      reader.onerror = () => showStatus('error', '파일을 읽지 못했어요.', '기존 기록은 그대로예요. 다시 시도해 주세요.');
      reader.readAsText(file);
    });
    $('btnImportNo').addEventListener('click', () => {
      ui.pendingImport = null;
      $('importConfirm').hidden = true;
      showStatus('info', '가져오기를 취소했어요.', '기존 기록은 그대로예요.');
      $('btnImport').focus();
    });
    $('btnImportYes').addEventListener('click', () => {
      const d = ui.pendingImport;
      ui.pendingImport = null;
      $('importConfirm').hidden = true;
      if (d) applyImport(d);
    });

    $('btnClear').addEventListener('click', () => {
      if (!hasAnyData()) { showStatus('info', '지울 데이터가 없어요.'); return; }
      $('clearConfirmText').textContent = countsText(state) + (state.active ? ', 진행 중인 일 1개' : '') +
        '를 모두 지울까요? 되돌릴 수 없어요. 먼저 내보내기를 해 두면 안전해요.';
      $('clearConfirm').hidden = false;
      $('btnClearNo').focus();
    });
    $('btnClearNo').addEventListener('click', () => { $('clearConfirm').hidden = true; $('btnClear').focus(); });
    $('btnClearYes').addEventListener('click', () => {
      state = S.empty();
      ui.panel = null; ui.revWeek = null; ui.editRecord = null;
      resetBlockForm();
      resetRoutineForm();
      $('clearConfirm').hidden = true;
      if (commit()) showStatus('info', '모든 데이터를 지웠어요.', '캘린더 탭에서 고정 일정을 넣는 것부터 다시 시작할 수 있어요.');
      renderAll();
      $('sampleBox').hidden = false;
      $('btnClear').focus();
    });

    $('btnSample').addEventListener('click', () => {
      if (hasAnyData()) return;
      state = window.Sample.build(new Date());
      if (commit()) showStatus('info', '예시 데이터를 넣었어요.', '대학생 한 명의 5주치 기록이에요. 설정(톱니바퀴) › 기록 관리 › 전체 삭제로 언제든 지울 수 있어요.');
      resetRoutineForm();
      renderAll();
      closeSettings();
      switchTab('today', 'todayH');
    });
  }

  function applyImport(d) {
    state = normalizeState(d);
    ui.panel = null; ui.revWeek = null; ui.editRecord = null;
    resetBlockForm();
    resetRoutineForm();
    if (commit()) showStatus('info', '기록을 가져왔어요.', countsText(state));
    renderAll();
    $('btnImport').focus();
  }

  /* 예전 데이터 옮기기: "매일(주 7회)"이던 시각·아무 때나 루틴은 "요일: 매일"로 */
  function normalizeState(d) {
    (d.routines || []).forEach((r) => {
      if (!C.isSituation(r) && r.perWeek === 7 && !(Array.isArray(r.days) && r.days.length)) { r.days = [0, 1, 2, 3, 4, 5, 6]; r.perWeek = null; }
    });
    if (!Array.isArray(d.events)) d.events = [];
    const used = [];
    (d.routines || []).forEach((r, i) => {
      if (!r.color) r.color = S.COLORS.find((c) => !used.includes(c)) || S.COLORS[i % S.COLORS.length];
      used.push(r.color);
    });
    return d;
  }

  // ---------- 시작 ----------
  function minuteTicker() {
    const m = C.minutesOfDay(new Date());
    if (m === ui.lastMinute) return;
    if (ui.tab !== 'today' || ui.panel) return;
    const box = $('todayDyn');
    if (box.contains(document.activeElement)) return; // 누르고 있는 버튼이 사라지지 않게
    renderToday();
  }

  /* ===== 앱 열 때 인트로: 로고 + 이름 + 이어 가는 루틴 정원 (약 1.8초, 누르면 건너뜀) ===== */
  const LEAF_D = 'M0 0C5 -6.5 15 -8.5 24 -1.5C24.8 -0.9 24.8 0.9 24 1.5C15 8.5 5 6.5 0 0Z';
  function plantSvg(kind) {
    const NS = 'http://www.w3.org/2000/svg';
    const el = (tag, attrs) => { const n = document.createElementNS(NS, tag); Object.entries(attrs).forEach(([k, v]) => n.setAttribute(k, v)); return n; };
    const leaf = (x, y, a, s) => el('path', { d: LEAF_D, class: 'pl-c', transform: 'translate(' + x + ' ' + y + ') rotate(' + a + ') scale(' + s + ')' });
    const stem = (d) => el('path', { d, class: 'pl-stem' });
    const svg = el('svg', { viewBox: '-22 -56 44 58', 'aria-hidden': 'true', class: 'pl' });
    if (kind === 'seed') svg.append(el('path', { d: 'M-10 0Q0 -6 10 0Z', class: 'pl-soil' }), el('ellipse', { cx: '0', cy: '-4', rx: '4.2', ry: '3', class: 'pl-c', transform: 'rotate(-20 0 -4)' }));
    else if (kind === 'sprout') svg.append(stem('M0 0V-14'), leaf(0, -14, -150, 0.45), leaf(0, -14, -30, 0.45));
    else if (kind === 'leaf') svg.append(stem('M0 0Q1.5 -16 0 -32'), leaf(0.6, -10, -28, 0.5), leaf(1, -19, -152, 0.5), leaf(0, -32, -72, 0.42));
    else {
      svg.append(stem('M0 0Q-1.5 -22 0 -44'), leaf(0, -13, -28, 0.5), leaf(-0.6, -24, -152, 0.48));
      for (let k = 0; k < 5; k++) svg.append(el('ellipse', { cx: '0', cy: '-4.8', rx: '3.4', ry: '5', class: 'pl-c', transform: 'translate(0 -44) rotate(' + k * 72 + ')' }));
      svg.append(el('circle', { cx: '0', cy: '-44', r: '2.6', class: 'pl-eye' }));
    }
    return svg;
  }
  function showSplash() {
    const reduce = !!(window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches);
    // 루틴 하나 = 한 포기. 이어 온 횟수의 자라는 단계(끊기면 씨앗), 많이 자란 순으로 8포기까지
    const plants = state.routines.map((r) => ({ r, n: C.streak(r, sitEnv()).current }))
      .sort((a, b) => b.n - a.n).slice(0, 8);
    // 가장 많이 자란 포기가 가운데, 나머지는 좌우로 번갈아
    const row = [];
    plants.forEach((p, i) => { if (i % 2) row.unshift(p); else row.push(p); });
    const logo = h('span', { class: 'sp-logo', 'aria-hidden': 'true' });
    logo.innerHTML = '<svg viewBox="0 0 32 32" width="100%" height="100%"><circle cx="16" cy="16" r="15" fill="#3B5A36"/>' +
      '<g transform="rotate(60 16 16)"><path class="sp-leaf a" d="M16 16C12.6 12.4 13 7.6 16 3.8 19 7.6 19.4 12.4 16 16Z" fill="#FBF8F0"/></g>' +
      '<g transform="rotate(-60 16 16)"><path class="sp-leaf b" d="M16 16C13.8 13.2 14 9.8 16 7.2 18 9.8 18.2 13.2 16 16Z" fill="#C9D6BD"/></g>' +
      '<circle cx="16" cy="16" r="1.7" fill="#FBF8F0"/></svg>';
    const ground = h('span', { class: 'sp-ground', 'aria-hidden': 'true' });
    ground.innerHTML = '<svg viewBox="0 0 400 40" preserveAspectRatio="none" width="100%" height="100%"><path d="M0 12Q200 4 400 12V40H0Z"/></svg>';
    const garden = h('div', { class: 'sp-garden', 'aria-hidden': 'true' }, ground,
      h('div', { class: 'sp-plants', style: '--n:' + Math.max(row.length, 4) }, row.map((p) => {
        const wrap = h('span', { class: 'sp-plant ' + rc(p.r) }, plantSvg(stageOf(p.n)));
        wrap.style.animationDelay = (0.65 + plants.indexOf(p) * 0.09).toFixed(2) + 's';
        return wrap;
      })));
    const box = h('div', { class: 'splash' + (reduce ? ' still' : ''), id: 'splash', 'aria-hidden': 'true' },
      h('div', { class: 'sp-center', 'aria-hidden': 'true' }, logo,
        h('p', { class: 'sp-name' }, '루틴메이커'),
        h('p', { class: 'sp-sub' }, '목표는 행동으로, 시간은 거울로')),
      garden);
    let done = false;
    let timer = 0;
    const onKey = (ev) => { if (ev.key === 'Enter' || ev.key === 'Escape' || ev.key === ' ') { ev.preventDefault(); close(); } };
    function close() {
      if (done) return;
      done = true;
      clearTimeout(timer);
      document.removeEventListener('keydown', onKey, true);
      box.classList.add('out');
      setTimeout(() => box.remove(), reduce ? 10 : 320);
    }
    box.addEventListener('click', close);
    document.addEventListener('keydown', onKey, true);
    document.body.append(box);
    if (reduce) timer = setTimeout(close, 600);
    else {
      // 화면이 그려진 뒤에야 애니메이션이 시작되므로, 마지막으로 돋는 것이 끝나고 잠깐 보여 준 뒤 닫는다 (늦어도 3초)
      const last = garden.querySelector('.sp-plant:last-child') ? [...garden.querySelectorAll('.sp-plant')].sort((a, b) => parseFloat(b.style.animationDelay) - parseFloat(a.style.animationDelay))[0] : box.querySelector('.sp-sub');
      last.addEventListener('animationend', () => { clearTimeout(timer); timer = setTimeout(close, 400); }, { once: true });
      timer = setTimeout(close, 3000);
    }
  }

  function init() {
    bindTabs();
    // 본문으로 건너뛰기: 주소의 #탭 표시를 바꾸지 않고, 지금 탭의 첫 제목으로 초점을 옮긴다
    $('skipLink').addEventListener('click', (ev) => {
      ev.preventDefault();
      const panel = $('panel-' + ui.tab);
      const target = (state.active && $('activeTitle')) || (panel && panel.querySelector('h2, h3')) || $('main');
      if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
      target.focus();
      target.scrollIntoView({ block: 'start' });
    });
    $('sideNewRoutine').addEventListener('click', openNewRoutine);
    $('sideOther').addEventListener('click', openOtherDialog);
    const onWide = () => { renderRoutines(); renderToday(); renderBlocksDialog(); if (ui.tab === 'calendar') renderCalendar(); };
    if (WIDE.addEventListener) WIDE.addEventListener('change', onWide);
    bindActive();
    bindTaskForm();
    bindRoutineForm();
    bindBlockForm();
    bindEditDialog();
    bindGuide();
    bindSettings();
    bindSuggestions();
    bindHolidayForm();
    bindSettingsForm();
    bindTimerShape();
    bindData();

    const res = S.load();
    // 아무 기록도 없이 처음 열면 앱 소개를 한 번 보여 준다
    if (res.ok && res.data === null && !location.hash) {
      let seen = true;
      try { seen = localStorage.getItem('routinemaker.introSeen') === '1'; if (!seen) localStorage.setItem('routinemaker.introSeen', '1'); } catch (e) { /* 저장소를 못 쓰면 보내지 않음 */ }
      if (!seen) { location.replace('intro.html'); return; }
    }
    if (!res.ok) {
      state = S.empty();
      if (res.reason === 'storage') {
        showStatus('error', '저장소를 열 수 없어요.',
          '사생활 보호 모드이거나 브라우저가 사이트 데이터 저장을 막고 있어요. 일반 창에서 열어 주세요. 이대로 쓰면 창을 닫을 때 기록이 사라져요.');
      } else {
        showStatus('error', '저장된 기록이 손상돼서 읽지 못했어요.',
          (res.backedUp ? '원래 데이터는 지우지 않고 따로 보관해 뒀어요. ' : '') +
          '내보낸 파일이 있다면 설정(톱니바퀴) › 기록 관리 › 가져오기로 되살릴 수 있어요. 없다면 새로 시작하면 돼요.');
      }
    } else {
      state = normalizeState(res.data || S.empty());
      clearStatus();
    }
    resetRoutineForm();
    resetBlockForm();
    const start = location.hash.slice(1);
    ui.routine = routineFromHash(start);
    switchTab(ui.routine ? 'routines' : start === 'week' ? 'calendar' : TABS.includes(start) ? start : 'today');
    if (start === 'sample') setTimeout(openSettings, 0); // 앱 소개의 '예시 데이터로 둘러보기'
    if (res.ok && state.settings.showIntro !== false && start !== 'sample') showSplash();
    renderAll();
    renderHolidayInfo();
    loadHolidays();
    setInterval(minuteTicker, 10000);
    document.addEventListener('visibilitychange', () => { if (!document.hidden) { renderActive(); minuteTicker(); } });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
})();
