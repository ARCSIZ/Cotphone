/**
 * telegram-plus.js — Telegram-клон в стиле iOS Telegram.
 *
 *  - шапка «Изм. · Чаты · (+) (✎)», режим редактирования: «Изм.» → «Готово»,
 *    кружки выбора у чатов, нижняя панель-таблетка превращается в
 *    «Прочитать все / В архив / Удалить» (последние две активны при выборе);
 *  - нижняя панель-таблетка с вкладками и скользящим индикатором;
 *  - архив, контакты, звонки;
 *  - группы (создание, участники, переименование, выход);
 *  - меню сообщения: ответить, изменить, копировать, переслать, удалить у себя/у всех;
 *  - голосовые сообщения (запись, отправка, проигрывание).
 * Работает через мост window.TGX из App.telegramApp (main.js).
 */
(function () {
  'use strict';
  if (document.body.dataset.page !== 'telegram') return;

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const $ = (id) => document.getElementById(id);
  let T = null; // window.TGX
  const state = { editing: false, selected: new Set(), view: 'main', tab: 'chats', replyTo: null, editMsg: null };

  // ════════════════════════════════════════════════════════════
  // Стили
  // ════════════════════════════════════════════════════════════
  const css = document.createElement('style');
  css.textContent = `
  :root{ --tab-bg:#1c1c1e; --pill-bg:rgba(118,118,128,.18); --sheet-bg:#fff; --sheet-sep:rgba(60,60,67,.18); --danger:#ff3b30; }
  html.dark{ --tab-bg:#1c1c1e; --pill-bg:rgba(118,118,128,.28); --sheet-bg:#1c1c1e; --sheet-sep:rgba(84,84,88,.6); }
  html:not(.dark){ --tab-bg:#f2f2f7; }
  #screenChats{ position:relative; }
  .tg-head{ height:52px; display:flex; align-items:center; justify-content:space-between; padding:0 14px; flex-shrink:0; position:relative; background:var(--bg); }
  .tg-title{ position:absolute; left:50%; transform:translateX(-50%); font-size:17px; font-weight:600; color:var(--text-primary); white-space:nowrap; pointer-events:none; transition:opacity .2s; }
  .tg-pill{ position:relative; z-index:1; height:36px; padding:0 15px; border:0; border-radius:18px; background:var(--pill-bg); color:var(--text-primary);
    font:500 16px -apple-system,system-ui,sans-serif; cursor:pointer; overflow:hidden; white-space:nowrap; transition:width .32s cubic-bezier(.3,1.25,.5,1), background .2s, transform .12s; }
  .tg-pill:active{ transform:scale(.94); }
  .tg-pill span{ display:inline-block; transition:opacity .16s ease, transform .3s cubic-bezier(.3,1.25,.5,1); }
  .tg-pill.swap span{ opacity:0; transform:scale(.7); }
  .tg-head-right{ display:flex; gap:10px; transition:opacity .22s ease, transform .3s cubic-bezier(.3,1.2,.5,1); }
  .tg-head-right.hide{ opacity:0; transform:scale(.8); pointer-events:none; }
  .tg-round{ width:36px; height:36px; border-radius:50%; border:0; display:flex; align-items:center; justify-content:center; cursor:pointer;
    background:var(--pill-bg); color:var(--text-primary); transition:transform .12s; }
  .tg-round.blue{ background:#2f80ed; color:#fff; }
  .tg-round:active{ transform:scale(.9); }
  /* список чатов */
  #chatsList{ padding-bottom:96px; }
  .chat-item{ transition:padding-left .3s cubic-bezier(.3,1.15,.5,1), background .15s; }
  .tg-check{ position:absolute; left:16px; top:50%; width:24px; height:24px; margin-top:-12px; border-radius:50%;
    border:1.6px solid rgba(142,142,147,.7); opacity:0; transform:scale(.4) translateX(-20px); transition:opacity .2s, transform .3s cubic-bezier(.3,1.2,.5,1), background .15s, border-color .15s; pointer-events:none; }
  body.tg-editing .chat-item{ padding-left:56px; }
  body.tg-editing .tg-check{ opacity:1; transform:none; }
  .chat-item.sel .tg-check{ background:#2f80ed; border-color:#2f80ed; }
  .chat-item.sel .tg-check::after{ content:''; position:absolute; left:7px; top:3px; width:6px; height:11px; border:solid #fff; border-width:0 2.2px 2.2px 0; transform:rotate(45deg); }
  .avatar-group{ border-radius:50%; }
  .tg-archive-row{ display:flex; align-items:center; gap:12px; padding:10px 12px 10px 16px; cursor:pointer; }
  .tg-archive-row .ic{ width:54px; height:54px; border-radius:50%; background:#8e8e93; display:flex; align-items:center; justify-content:center; color:#fff; flex-shrink:0; }
  .tg-archive-row .t{ flex:1; min-width:0; border-bottom:.5px solid var(--border); padding:8px 0 14px; }
  .tg-archive-row b{ display:block; font-size:16px; color:var(--text-primary); font-weight:600; }
  .tg-archive-row small{ font-size:14px; color:var(--text-secondary); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; display:block; }
  .tg-alt{ position:absolute; left:0; right:0; top:52px; bottom:0; overflow-y:auto; background:var(--bg); padding-bottom:96px; display:none; }
  .tg-alt.show{ display:block; }
  .tg-alt-head{ font-size:13px; text-transform:uppercase; color:var(--text-secondary); padding:16px 16px 6px; letter-spacing:.3px; }
  .tg-row{ display:flex; align-items:center; gap:12px; padding:8px 16px; cursor:pointer; }
  .tg-row:active{ background:var(--active-overlay); }
  .tg-row .av{ width:44px; height:44px; border-radius:50%; flex-shrink:0; display:flex; align-items:center; justify-content:center; color:#fff; font-weight:600; overflow:hidden; font-size:16px; }
  .tg-row .av img{ width:100%; height:100%; object-fit:cover; }
  .tg-row .tx{ flex:1; min-width:0; border-bottom:.5px solid var(--border); padding:6px 0 12px; }
  .tg-row .tx b{ display:block; font-size:16px; font-weight:500; color:var(--text-primary); }
  .tg-row .tx small{ display:block; font-size:14px; color:var(--text-secondary); }
  .tg-row .ck{ width:22px; height:22px; border-radius:50%; border:1.6px solid rgba(142,142,147,.7); flex-shrink:0; position:relative; }
  .tg-row.sel .ck{ background:#2f80ed; border-color:#2f80ed; }
  .tg-row.sel .ck::after{ content:''; position:absolute; left:6.5px; top:2.5px; width:5px; height:10px; border:solid #fff; border-width:0 2px 2px 0; transform:rotate(45deg); }
  .tg-empty{ text-align:center; color:var(--text-secondary); padding:70px 30px; font-size:15px; line-height:1.4; }
  .tg-empty svg{ display:block; margin:0 auto 14px; opacity:.55; }
  .tg-link{ color:#2f80ed; }
  /* нижняя таблетка */
  .tg-bottom{ position:absolute; left:14px; right:14px; bottom:14px; height:64px; z-index:30; pointer-events:none; }
  .tg-tabbar, .tg-actions{ position:absolute; inset:0; pointer-events:auto; transition:opacity .22s ease, transform .38s cubic-bezier(.3,1.2,.45,1); }
  .tg-tabbar{ display:flex; align-items:stretch; padding:4px; border-radius:32px;
    background:linear-gradient(180deg, color-mix(in srgb, var(--tab-bg) 92%, #fff 8%), var(--tab-bg));
    box-shadow:0 10px 30px rgba(0,0,0,.28), inset 0 1px 0 rgba(255,255,255,.14), inset 0 -1px 0 rgba(0,0,0,.25), 0 0 0 .5px rgba(255,255,255,.08); }
  html:not(.dark) .tg-tabbar{ box-shadow:0 8px 26px rgba(0,0,0,.14), inset 0 1px 0 rgba(255,255,255,.9), 0 0 0 .5px rgba(0,0,0,.06); }
  .tg-tab{ flex:1; position:relative; z-index:1; border:0; background:none; display:flex; flex-direction:column; align-items:center; justify-content:center; gap:2px;
    color:var(--text-primary); opacity:.92; font:500 11px -apple-system,system-ui,sans-serif; cursor:pointer; transition:color .25s; }
  .tg-tab svg{ transition:transform .25s cubic-bezier(.3,1.4,.5,1); }
  .tg-tab:active svg{ transform:scale(.86); }
  .tg-tab.active{ color:#2f80ed; opacity:1; }
  .tg-tab-indicator{ position:absolute; top:4px; bottom:4px; left:4px; border-radius:28px; z-index:0;
    background:radial-gradient(120% 140% at 30% 0%, rgba(255,255,255,.16), rgba(255,255,255,.05) 55%, rgba(255,255,255,.02));
    box-shadow:inset 0 1px 0 rgba(255,255,255,.18), inset 0 -1px 1px rgba(0,0,0,.25), 0 2px 8px rgba(0,0,0,.18);
    transition:transform .42s cubic-bezier(.3,1.25,.45,1), width .42s cubic-bezier(.3,1.25,.45,1); }
  html:not(.dark) .tg-tab-indicator{ background:radial-gradient(120% 140% at 30% 0%, rgba(255,255,255,.95), rgba(255,255,255,.7)); box-shadow:0 2px 10px rgba(0,0,0,.1), inset 0 -1px 1px rgba(0,0,0,.05); }
  .tg-tab-avatar{ width:26px; height:26px; border-radius:50%; overflow:hidden; display:flex; align-items:center; justify-content:center; color:#fff; font-size:11px; font-weight:700; background:#f5a623; }
  .tg-tab-avatar img{ width:100%; height:100%; object-fit:cover; }
  .tg-tab-badge{ position:absolute; top:5px; left:calc(50% + 6px); min-width:18px; height:18px; padding:0 5px; border-radius:9px; background:#ff3b30; color:#fff; font:700 11px/18px -apple-system,system-ui,sans-serif; font-style:normal; }
  .tg-actions{ display:flex; gap:8px; opacity:0; transform:translateY(14px) scale(.92); pointer-events:none; }
  .tg-act{ flex:1; border:0; border-radius:32px; color:var(--text-primary); font:500 15.5px -apple-system,system-ui,sans-serif; cursor:pointer;
    background:linear-gradient(180deg, color-mix(in srgb, var(--tab-bg) 92%, #fff 8%), var(--tab-bg));
    box-shadow:0 10px 30px rgba(0,0,0,.25), inset 0 1px 0 rgba(255,255,255,.14), 0 0 0 .5px rgba(255,255,255,.08); transition:opacity .2s, transform .12s; }
  .tg-act:first-child{ flex:1.25; }
  .tg-act:active:not(:disabled){ transform:scale(.95); }
  .tg-act:disabled{ opacity:.42; cursor:default; }
  .tg-act.danger:not(:disabled){ color:var(--danger); }
  .tg-bottom.editing .tg-tabbar{ opacity:0; transform:translateY(14px) scale(.92); pointer-events:none; }
  .tg-bottom.editing .tg-actions{ opacity:1; transform:none; pointer-events:auto; }
  #screenChats .chats-empty{ padding-bottom:90px; }
  /* сообщения */
  .msg-wrap.sys{ justify-content:center; }
  .msg-system{ text-align:center; padding:4px 0; }
  .msg-system span{ display:inline-block; padding:4px 11px; border-radius:12px; background:var(--day-pill-bg); color:var(--day-pill-text); font-size:13px; font-weight:500; max-width:85%; }
  .msg-sender{ font-size:13.5px; font-weight:600; margin-bottom:1px; }
  .msg-fwd{ font-size:13px; color:#2f80ed; margin-bottom:2px; }
  .msg-wrap.out .msg-fwd{ color:inherit; opacity:.85; }
  .msg-reply{ display:block; border-left:3px solid #2f80ed; background:rgba(47,128,237,.12); border-radius:6px; padding:3px 8px; margin:2px 0 4px; cursor:pointer; max-width:260px; }
  .msg-wrap.out .msg-reply{ border-left-color:currentColor; background:rgba(255,255,255,.14); }
  html:not(.dark) .msg-wrap.out .msg-reply{ background:rgba(0,0,0,.06); border-left-color:#2f80ed; }
  .msg-reply b{ display:block; font-size:13px; font-weight:600; color:#2f80ed; }
  .msg-wrap.out .msg-reply b{ color:inherit; }
  html:not(.dark) .msg-wrap.out .msg-reply b{ color:#2f80ed; }
  .msg-reply span{ display:block; font-size:13.5px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; opacity:.85; }
  .msg-edited{ font-size:11px; opacity:.55; margin-right:3px; }
  .msg-wrap.hl .bubble, .msg-wrap.hl .bubble-photo{ animation:tgHl 1.2s ease; }
  @keyframes tgHl{ 0%,60%{ box-shadow:0 0 0 3px rgba(47,128,237,.6);} 100%{ box-shadow:none; } }
  .bubble-media{ padding:4px 4px 6px; }
  .bubble-media .bubble-photo.inner{ margin:2px 0 4px; max-width:100%; }
  .bubble-media .bubble-text{ padding:0 8px; display:block; }
  .bubble-media .msg-meta{ padding:0 8px; }
  .photo-meta{ position:absolute; right:8px; bottom:8px; background:rgba(0,0,0,.45); color:#fff; font-size:11.5px; padding:1px 7px; border-radius:10px; display:flex; align-items:center; gap:3px; }
  .bubble-photo{ position:relative; }
  .bubble-voice{ min-width:220px; }
  .voice{ display:flex; align-items:center; gap:10px; padding:2px 0 0; }
  .voice-play{ width:42px; height:42px; border-radius:50%; border:0; background:#2f80ed; color:#fff; display:flex; align-items:center; justify-content:center; cursor:pointer; flex-shrink:0; }
  .msg-wrap.out .voice-play{ background:#fff; color:#2f80ed; }
  html:not(.dark) .msg-wrap.out .voice-play{ background:#2f80ed; color:#fff; }
  .voice-play .i-pause{ display:none; }
  .voice.playing .i-play{ display:none; } .voice.playing .i-pause{ display:block; }
  .voice-body{ flex:1; min-width:0; }
  .voice-wave{ position:relative; height:24px; display:flex; align-items:flex-end; gap:2px; }
  .voice-wave i{ flex:1; min-width:2px; border-radius:2px; background:currentColor; opacity:.35; }
  .voice-prog{ position:absolute; inset:0; width:0; overflow:hidden; pointer-events:none; }
  .voice-dur{ font-size:12px; opacity:.6; }
  /* меню сообщения */
  .tg-menu-bg{ position:fixed; inset:0; z-index:200; background:rgba(0,0,0,.28); backdrop-filter:blur(10px); -webkit-backdrop-filter:blur(10px); opacity:0; transition:opacity .2s; }
  .tg-menu-bg.show{ opacity:1; }
  .tg-menu-msg{ position:fixed; z-index:201; pointer-events:none; transition:transform .25s cubic-bezier(.3,1.2,.5,1); }
  .tg-menu{ position:fixed; z-index:202; width:232px; border-radius:14px; overflow:hidden; background:var(--sheet-bg); box-shadow:0 14px 40px rgba(0,0,0,.35);
    transform:scale(.6); opacity:0; transition:transform .28s cubic-bezier(.3,1.3,.5,1), opacity .18s; }
  .tg-menu.show{ transform:none; opacity:1; }
  .tg-menu button{ width:100%; display:flex; align-items:center; justify-content:space-between; gap:10px; padding:12px 16px; border:0; background:none; color:var(--text-primary);
    font:400 16px -apple-system,system-ui,sans-serif; cursor:pointer; border-top:.5px solid var(--sheet-sep); text-align:left; }
  .tg-menu button:first-child{ border-top:0; }
  .tg-menu button:active, .tg-menu button:hover{ background:var(--active-overlay); }
  .tg-menu button.danger{ color:var(--danger); }
  .tg-menu svg{ flex-shrink:0; }
  /* листы */
  .tg-sheet-bg{ position:fixed; inset:0; z-index:300; background:rgba(0,0,0,.4); opacity:0; transition:opacity .22s; }
  .tg-sheet-bg.show{ opacity:1; }
  .tg-sheet{ position:fixed; left:8px; right:8px; bottom:8px; z-index:301; transform:translateY(110%); transition:transform .32s cubic-bezier(.3,1.1,.5,1); max-height:82%; display:flex; flex-direction:column; }
  .tg-sheet.show{ transform:none; }
  .tg-sheet .card{ background:var(--sheet-bg); border-radius:14px; overflow:hidden; }
  .tg-sheet .card + .card{ margin-top:8px; }
  .tg-sheet .scroll{ overflow-y:auto; max-height:56vh; }
  .tg-sheet .ttl{ text-align:center; font-size:13px; color:var(--text-secondary); padding:13px 16px; border-bottom:.5px solid var(--sheet-sep); }
  .tg-sheet .big-ttl{ font-size:17px; font-weight:600; color:var(--text-primary); text-align:center; padding:14px 16px 6px; }
  .tg-sheet .opt{ width:100%; padding:16px; border:0; background:none; color:#2f80ed; font:400 18px -apple-system,system-ui,sans-serif; cursor:pointer; border-top:.5px solid var(--sheet-sep); }
  .tg-sheet .opt:first-child{ border-top:0; }
  .tg-sheet .opt.danger{ color:var(--danger); }
  .tg-sheet .opt.bold{ font-weight:600; }
  .tg-sheet .opt:active{ background:var(--active-overlay); }
  .tg-sheet input.tg-in{ display:block; width:calc(100% - 24px); margin:8px 12px 12px; box-sizing:border-box; padding:11px 12px; border-radius:10px; border:0; outline:none;
    background:var(--input-bg); color:var(--text-primary); font:16px -apple-system,system-ui,sans-serif; user-select:text; -webkit-user-select:text; }
  /* редактирование / ответ над полем ввода */
  .tg-ctx{ display:flex; align-items:center; gap:10px; padding:7px 12px; background:var(--bg); border-top:.5px solid var(--border); }
  .tg-ctx[hidden]{ display:none; }
  .tg-ctx .bar{ width:3px; align-self:stretch; border-radius:2px; background:#2f80ed; }
  .tg-ctx .tx{ flex:1; min-width:0; }
  .tg-ctx b{ display:block; color:#2f80ed; font-size:14px; font-weight:600; }
  .tg-ctx span{ display:block; color:var(--text-primary); font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; }
  .tg-ctx button{ border:0; background:none; color:var(--text-secondary); width:30px; height:30px; cursor:pointer; display:flex; align-items:center; justify-content:center; }
  .tg-ctx svg.lead{ color:#2f80ed; flex-shrink:0; }
  /* голосовые: кнопка и запись */
  .msg-input-bar{ position:relative; }
  .tg-mic{ width:36px; height:36px; border-radius:50%; border:0; background:none; color:var(--text-secondary); display:flex; align-items:center; justify-content:center; cursor:pointer; flex-shrink:0; touch-action:none; }
  .tg-mic:active{ color:#2f80ed; }
  .msg-input-bar.empty .msg-circle-btn{ display:none; }
  .msg-input-bar:not(.empty) .tg-mic{ display:none; }
  .tg-rec{ position:absolute; inset:0; display:none; align-items:center; gap:12px; padding:0 10px 0 16px; background:var(--bg); z-index:5; }
  .tg-rec.show{ display:flex; }
  .tg-rec .dot{ width:10px; height:10px; border-radius:50%; background:#ff3b30; animation:tgBlink 1s infinite; }
  @keyframes tgBlink{ 50%{ opacity:.2; } }
  .tg-rec .time{ font-variant-numeric:tabular-nums; color:var(--text-primary); font-size:16px; }
  .tg-rec .hint{ flex:1; text-align:center; color:var(--text-secondary); font-size:14px; }
  .tg-rec .cancel{ border:0; background:none; color:#2f80ed; font:500 15px -apple-system,system-ui,sans-serif; cursor:pointer; }
  .tg-rec .send{ width:40px; height:40px; border-radius:50%; border:0; background:#2f80ed; color:#fff; display:flex; align-items:center; justify-content:center; cursor:pointer; }
  /* экраны групп */
  .tg-page{ position:fixed; inset:0; z-index:250; background:var(--bg); display:flex; flex-direction:column; transform:translateX(100%); transition:transform .34s cubic-bezier(.3,1,.4,1); }
  .tg-page.show{ transform:none; }
  .tg-page .ph{ height:52px; margin-top:44px; display:flex; align-items:center; justify-content:space-between; padding:0 14px; flex-shrink:0; }
  .tg-page .ph b{ font-size:17px; color:var(--text-primary); font-weight:600; }
  .tg-page .ph button{ border:0; background:none; color:#2f80ed; font:500 16px -apple-system,system-ui,sans-serif; cursor:pointer; padding:6px 2px; }
  .tg-page .ph button:disabled{ opacity:.4; }
  .tg-page .body{ flex:1; overflow-y:auto; }
  .tg-page .field{ margin:10px 16px; display:flex; align-items:center; gap:12px; }
  .tg-page .field .gav{ width:56px; height:56px; border-radius:50%; background:#2f80ed; display:flex; align-items:center; justify-content:center; color:#fff; flex-shrink:0; }
  .tg-page input{ flex:1; border:0; outline:none; background:var(--input-bg); color:var(--text-primary); border-radius:10px; padding:12px; font:16px -apple-system,system-ui,sans-serif; user-select:text; -webkit-user-select:text; min-width:0; }
  .tg-chips{ display:flex; flex-wrap:wrap; gap:6px; padding:0 16px; }
  .tg-chip{ display:inline-flex; align-items:center; gap:6px; background:rgba(47,128,237,.15); color:#2f80ed; border-radius:14px; padding:4px 10px; font-size:14px; cursor:pointer; }
  .tg-owner{ font-size:12px; color:#2f80ed; margin-left:6px; font-weight:600; }
  `;
  document.head.appendChild(css);

  // ════════════════════════════════════════════════════════════
  // Утилиты интерфейса
  // ════════════════════════════════════════════════════════════
  const ICON = {
    reply: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M10 7L4 12.5 10 18v-3.6c5 0 8.2 1.4 10 5.1-.7-5.2-3.6-9.6-10-10.4V7Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    edit: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M15.5 4.5l4 4L9 19l-5 1 1-5L15.5 4.5Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    copy: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><rect x="8" y="8" width="12" height="12" rx="2.5" stroke="currentColor" stroke-width="1.7"/><path d="M16 8V6.5A2.5 2.5 0 0 0 13.5 4h-7A2.5 2.5 0 0 0 4 6.5v7A2.5 2.5 0 0 0 6.5 16H8" stroke="currentColor" stroke-width="1.7"/></svg>',
    fwd: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M14 7l6 5.5-6 5.5v-3.6c-5 0-8.2 1.4-10 5.1.7-5.2 3.6-9.6 10-10.4V7Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>',
    del: '<svg width="20" height="20" viewBox="0 0 24 24" fill="none"><path d="M4.5 7h15M9.5 7V5h5v2M6.5 7l1 13h9l1-13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    mic: '<svg width="24" height="24" viewBox="0 0 24 24" fill="none"><rect x="8.5" y="3" width="7" height="12" rx="3.5" stroke="currentColor" stroke-width="1.8"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    send: '<svg width="18" height="18" viewBox="0 0 18 18" fill="none"><path d="M9 15V3M3.5 8.5L9 3l5.5 5.5" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
    close: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg>',
    archive: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><rect x="3" y="4" width="18" height="5" rx="1.5" stroke="currentColor" stroke-width="1.8"/><path d="M5 9v9.5A1.5 1.5 0 0 0 6.5 20h11a1.5 1.5 0 0 0 1.5-1.5V9M10 13h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>',
    group: '<svg width="26" height="26" viewBox="0 0 24 24" fill="none"><circle cx="9" cy="8.5" r="3.2" fill="currentColor"/><path d="M3 18.5c.8-3 3.2-4.6 6-4.6s5.2 1.6 6 4.6" stroke="currentColor" stroke-width="2" stroke-linecap="round"/><circle cx="16.8" cy="9.5" r="2.5" fill="currentColor" opacity=".75"/><path d="M16.5 13.9c2.1.2 3.7 1.6 4.4 3.9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" opacity=".75"/></svg>',
  };
  function avatarBlock(url, name, id, size) {
    const bg = url ? 'transparent' : T.colorForId(id);
    const inner = url ? `<img src="${T.API_BASE}${esc(url)}" alt="">` : esc(T.initialsFor(name));
    return `<div class="av" style="background:${bg};${size ? `width:${size}px;height:${size}px;` : ''}">${inner}</div>`;
  }
  function plural(n, a, b, c) { const m10 = n % 10, m100 = n % 100; return n + ' ' + (m10 === 1 && m100 !== 11 ? a : m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20) ? b : c); }

  function sheet(html, opts) {
    const bg = document.createElement('div'); bg.className = 'tg-sheet-bg';
    const sh = document.createElement('div'); sh.className = 'tg-sheet';
    sh.innerHTML = html;
    document.body.appendChild(bg); document.body.appendChild(sh);
    requestAnimationFrame(() => { bg.classList.add('show'); sh.classList.add('show'); });
    const close = () => {
      bg.classList.remove('show'); sh.classList.remove('show');
      setTimeout(() => { bg.remove(); sh.remove(); }, 320);
      if (opts && opts.onClose) opts.onClose();
    };
    bg.addEventListener('click', close);
    sh.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) close(); });
    return { el: sh, close };
  }
  function confirmSheet(title, actions) {
    return new Promise((resolve) => {
      let done = false;
      const s = sheet(`<div class="card">${title ? `<div class="ttl">${esc(title)}</div>` : ''}${actions.map((a, i) => `<button class="opt ${a.danger ? 'danger' : ''}" data-i="${i}">${esc(a.label)}</button>`).join('')}</div>
        <div class="card"><button class="opt bold" data-close>Отмена</button></div>`, { onClose: () => { if (!done) resolve(null); } });
      s.el.querySelectorAll('[data-i]').forEach((b) => b.addEventListener('click', () => { done = true; s.close(); resolve(actions[Number(b.dataset.i)].value); }));
    });
  }
  function promptSheet(title, placeholder, value) {
    return new Promise((resolve) => {
      let done = false;
      const s = sheet(`<div class="card"><div class="big-ttl">${esc(title)}</div><input class="tg-in" maxlength="64" placeholder="${esc(placeholder || '')}" value="${esc(value || '')}">
        <button class="opt bold" data-ok>Готово</button></div><div class="card"><button class="opt" data-close>Отмена</button></div>`, { onClose: () => { if (!done) resolve(null); } });
      const inp = s.el.querySelector('input');
      setTimeout(() => inp.focus(), 300);
      const ok = () => { const v = inp.value.trim(); if (!v) return; done = true; s.close(); resolve(v); };
      s.el.querySelector('[data-ok]').addEventListener('click', ok);
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') ok(); });
    });
  }
  function apiErr(e) { return (e && e.data && e.data.error) || (e && e.message) || 'error'; }

  // ════════════════════════════════════════════════════════════
  // Список чатов: режим редактирования, архив, вкладки
  // ════════════════════════════════════════════════════════════
  function setEditing(on) {
    if (state.editing === on) return;
    state.editing = on;
    if (!on) state.selected.clear();
    document.body.classList.toggle('tg-editing', on);
    $('tgBottom').classList.toggle('editing', on);
    $('tgHeadRight').classList.toggle('hide', on || state.view === 'archive');
    morphPill(on ? 'Готово' : (state.view === 'archive' ? 'Назад' : 'Изм.'));
    if (on && state.tab !== 'chats') selectTab('chats');
    T.renderChats();
    updateActions();
  }
  function morphPill(label) {
    const pill = $('tgEditBtn'), span = $('tgEditLabel');
    if (span.textContent === label) return;
    const from = pill.getBoundingClientRect().width;
    pill.style.width = from + 'px';
    pill.classList.add('swap');
    setTimeout(() => {
      span.textContent = label;
      pill.style.width = 'auto';
      const to = pill.getBoundingClientRect().width;
      pill.style.width = from + 'px';
      void pill.offsetWidth;
      pill.style.width = to + 'px';
      pill.classList.remove('swap');
      setTimeout(() => { pill.style.width = ''; }, 360);
    }, 130);
  }
  function updateActions() {
    const n = state.selected.size;
    const act = (k) => document.querySelector(`[data-tg-act="${k}"]`);
    act('archive').disabled = n === 0;
    act('delete').disabled = n === 0;
    act('archive').textContent = state.view === 'archive' ? 'Из архива' : 'В архив';
    act('readall').textContent = n ? 'Прочитать' : 'Прочитать все';
  }
  function setView(view) {
    state.view = view;
    state.selected.clear();
    $('tgTitle').textContent = view === 'archive' ? 'Архив' : 'Чаты';
    $('tgHeadRight').classList.toggle('hide', view === 'archive' || state.editing);
    morphPill(state.editing ? 'Готово' : (view === 'archive' ? 'Назад' : 'Изм.'));
    $('chatsList').scrollTop = 0;
    T.renderChats();
  }

  function afterRenderChats() {
    const list = $('chatsList');
    if (!list) return;
    list.querySelectorAll('.chat-item').forEach((el) => {
      el.classList.toggle('sel', state.selected.has(Number(el.dataset.chatId)));
      if (!el.querySelector('.tg-check')) { const c = document.createElement('div'); c.className = 'tg-check'; el.prepend(c); }
    });
    // строка «Архив» сверху списка
    const archived = T.chats.filter((c) => c.archived);
    let row = $('tgArchiveRow');
    if (state.view === 'main' && archived.length && !state.editing) {
      if (!row) { row = document.createElement('div'); row.id = 'tgArchiveRow'; row.className = 'tg-archive-row'; row.addEventListener('click', () => setView('archive')); }
      const unread = archived.reduce((s, c) => s + (parseInt(c.unread_count, 10) || 0), 0);
      row.innerHTML = `<div class="ic">${ICON.archive}</div><div class="t"><b>Архив${unread ? ` <span style="color:var(--text-secondary);font-weight:500">· ${unread}</span>` : ''}</b><small>${esc(archived.map((c) => c.other_name).join(', '))}</small></div>`;
      if (list.firstElementChild !== row) list.insertBefore(row, list.firstChild);
    } else if (row) row.remove();
    // бейдж непрочитанных на вкладке «Чаты»
    const total = T.chats.filter((c) => !c.archived).reduce((s, c) => s + (parseInt(c.unread_count, 10) || 0), 0);
    const b = $('tgChatsBadge');
    if (b) { b.hidden = !total; b.textContent = total > 99 ? '99+' : String(total); }
    const empty = $('chatsEmpty');
    if (empty && state.view === 'archive') { const p = empty.querySelector('p'); if (p) p.textContent = 'В архиве пусто.'; }
    else if (empty) { const p = empty.querySelector('p'); if (p) p.textContent = 'Нет чатов. Найдите друга по @нику!'; }
  }

  function onChatClick(c, div) {
    if (!state.editing) { T.openChat(c); return; }
    const id = Number(c.chat_id);
    if (state.selected.has(id)) state.selected.delete(id); else state.selected.add(id);
    div.classList.toggle('sel', state.selected.has(id));
    updateActions();
  }

  async function runAction(kind) {
    const ids = [...state.selected];
    try {
      if (kind === 'readall') {
        if (ids.length) {
          ids.forEach((id) => T.sendWS({ type: 'read', chatId: id }));
          T.chats.forEach((c) => { if (ids.includes(Number(c.chat_id))) c.unread_count = 0; });
        } else {
          await T.api('/api/telegram/chats/read-all', { method: 'POST' });
          T.chats.forEach((c) => { c.unread_count = 0; });
        }
        setEditing(false); T.renderChats(); return;
      }
      if (!ids.length) return;
      if (kind === 'archive') {
        const toArchive = state.view !== 'archive';
        await T.api('/api/telegram/chats/archive', { method: 'POST', body: { chatIds: ids, archived: toArchive } });
        T.chats.forEach((c) => { if (ids.includes(Number(c.chat_id))) c.archived = toArchive; });
        T.showToast(toArchive ? (ids.length > 1 ? 'Чаты перемещены в архив' : 'Чат перемещён в архив') : 'Возвращено из архива');
        setEditing(false); T.renderChats(); return;
      }
      if (kind === 'delete') {
        const groups = T.chats.filter((c) => ids.includes(Number(c.chat_id)) && c.kind === 'group').length;
        const ok = await confirmSheet(ids.length > 1 ? `Удалить ${plural(ids.length, 'чат', 'чата', 'чатов')}?` : 'Удалить чат?',
          [{ label: groups ? 'Удалить и выйти из групп' : 'Удалить', value: true, danger: true }]);
        if (!ok) return;
        await T.api('/api/telegram/chats/delete', { method: 'POST', body: { chatIds: ids } });
        T.chats = T.chats.filter((c) => !ids.includes(Number(c.chat_id)));
        setEditing(false); T.renderChats();
      }
    } catch (e) { T.showToast('Не получилось: ' + apiErr(e)); }
  }

  // ── вкладки ───────────────────────────────────────────────────
  function moveIndicator() {
    const bar = $('tgTabbar'), ind = $('tgTabIndicator');
    const tab = bar.querySelector('.tg-tab.active');
    if (!tab) return;
    const br = bar.getBoundingClientRect(), tr = tab.getBoundingClientRect();
    ind.style.width = tr.width + 'px';
    ind.style.transform = `translateX(${tr.left - br.left - 4}px)`;
  }
  function selectTab(tab) {
    if (tab === 'settings') { T.showProfile(); return; }
    state.tab = tab;
    document.querySelectorAll('.tg-tab').forEach((t) => t.classList.toggle('active', t.dataset.tgTab === tab));
    moveIndicator();
    $('tgTitle').textContent = tab === 'contacts' ? 'Контакты' : tab === 'calls' ? 'Звонки' : (state.view === 'archive' ? 'Архив' : 'Чаты');
    $('tgEditBtn').style.visibility = tab === 'chats' ? '' : 'hidden';
    $('tgHeadRight').classList.toggle('hide', tab !== 'chats' || state.view === 'archive' || state.editing);
    let alt = $('tgAlt');
    if (!alt) { alt = document.createElement('div'); alt.id = 'tgAlt'; alt.className = 'tg-alt'; $('screenChats').appendChild(alt); }
    alt.classList.toggle('show', tab !== 'chats');
    if (tab === 'contacts') renderContacts(alt);
    if (tab === 'calls') alt.innerHTML = `<div class="tg-empty"><svg width="54" height="54" viewBox="0 0 24 24" fill="none"><path d="M6.6 3.5c.6-.3 1.3-.1 1.6.5l1.6 3.2c.3.6.1 1.2-.4 1.6l-1.5 1.1a11 11 0 0 0 5.2 5.2l1.1-1.5c.4-.5 1-.7 1.6-.4l3.2 1.6c.6.3.8 1 .5 1.6l-1 2.1c-.4.8-1.3 1.2-2.2 1-7-1.4-12.1-6.5-13.5-13.5-.2-.9.2-1.8 1-2.2l2.8-1.3Z" stroke="currentColor" stroke-width="1.5"/></svg>Звонков пока нет.<br>Здесь появятся ваши недавние звонки.</div>`;
  }
  function contactsFromChats() {
    const seen = new Set();
    return T.chats.filter((c) => c.kind !== 'group' && c.other_handle && c.other_handle !== 'telegram' && !seen.has(c.other_user_id) && seen.add(c.other_user_id))
      .sort((a, b) => String(a.other_name).localeCompare(String(b.other_name), 'ru'));
  }
  function renderContacts(alt) {
    const list = contactsFromChats();
    alt.innerHTML = `<div class="tg-row" data-act="find"><div class="av" style="background:#2f80ed">${ICON.reply.replace('M10 7L4', 'M10 7L4')}</div><div class="tx"><b class="tg-link">Найти по @нику</b></div></div>
      <div class="tg-row" data-act="group"><div class="av" style="background:#2f80ed">${ICON.group}</div><div class="tx"><b class="tg-link">Создать группу</b></div></div>
      <div class="tg-alt-head">Контакты</div>
      ${list.length ? list.map((c) => `<div class="tg-row" data-chat="${c.chat_id}">${avatarBlock(c.other_avatar, c.other_name, c.other_user_id)}<div class="tx"><b>${esc(c.other_name)}</b><small>${c.other_online ? '<span class="tg-link">в сети</span>' : '@' + esc(c.other_handle)}</small></div></div>`).join('')
        : '<div class="tg-empty">Контактов пока нет — напишите кому-нибудь, и он появится здесь.</div>'}`;
    alt.querySelector('[data-act="find"]').addEventListener('click', () => T.showNewChat());
    alt.querySelector('[data-act="group"]').addEventListener('click', () => openGroupCreate());
    alt.querySelectorAll('[data-chat]').forEach((r) => r.addEventListener('click', () => {
      const c = T.chats.find((x) => String(x.chat_id) === r.dataset.chat);
      if (c) { selectTab('chats'); T.openChat(c); }
    }));
  }

  // ════════════════════════════════════════════════════════════
  // Группы
  // ════════════════════════════════════════════════════════════
  function openGroupCreate() {
    const picked = new Map(); // handle -> {name, id, avatar}
    const page = document.createElement('div');
    page.className = 'tg-page';
    page.innerHTML = `<div class="ph"><button data-cancel>Отмена</button><b>Новая группа</b><button data-create disabled>Создать</button></div>
      <div class="body">
        <div class="field"><div class="gav">${ICON.group}</div><input id="tgGroupTitle" maxlength="64" placeholder="Название группы"></div>
        <div class="field"><input id="tgGroupSearch" placeholder="Добавить по @нику" autocapitalize="none"></div>
        <div class="tg-chips" id="tgGroupChips"></div>
        <div class="tg-alt-head">Участники</div>
        <div id="tgGroupList"></div>
      </div>`;
    document.body.appendChild(page);
    requestAnimationFrame(() => page.classList.add('show'));
    const close = () => { page.classList.remove('show'); setTimeout(() => page.remove(), 360); };
    const titleIn = page.querySelector('#tgGroupTitle');
    const searchIn = page.querySelector('#tgGroupSearch');
    const createBtn = page.querySelector('[data-create]');
    const refresh = () => {
      createBtn.disabled = !titleIn.value.trim() || picked.size === 0;
      page.querySelector('#tgGroupChips').innerHTML = [...picked.entries()].map(([h, u]) => `<span class="tg-chip" data-unpick="${esc(h)}">${esc(u.name)} ${ICON.close}</span>`).join('');
      page.querySelectorAll('[data-unpick]').forEach((c) => c.addEventListener('click', () => { picked.delete(c.dataset.unpick); refresh(); renderList(lastList); }));
    };
    let lastList = contactsFromChats().map((c) => ({ handle: c.other_handle, name: c.other_name, id: c.other_user_id, avatar: c.other_avatar }));
    const renderList = (list) => {
      lastList = list;
      const el = page.querySelector('#tgGroupList');
      el.innerHTML = list.length ? list.map((u) => `<div class="tg-row${picked.has(u.handle) ? ' sel' : ''}" data-h="${esc(u.handle)}">${avatarBlock(u.avatar, u.name, u.id)}<div class="tx"><b>${esc(u.name)}</b><small>@${esc(u.handle)}</small></div><div class="ck"></div></div>`).join('')
        : '<div class="tg-empty" style="padding:30px">Никого не найдено</div>';
      el.querySelectorAll('[data-h]').forEach((r) => r.addEventListener('click', () => {
        const u = list.find((x) => x.handle === r.dataset.h);
        if (picked.has(u.handle)) picked.delete(u.handle); else picked.set(u.handle, u);
        r.classList.toggle('sel', picked.has(u.handle));
        refresh();
      }));
    };
    renderList(lastList);
    let st = null;
    searchIn.addEventListener('input', () => {
      clearTimeout(st);
      const q = searchIn.value.trim().replace(/^@/, '');
      if (!q) { renderList(contactsFromChats().map((c) => ({ handle: c.other_handle, name: c.other_name, id: c.other_user_id, avatar: c.other_avatar }))); return; }
      st = setTimeout(async () => {
        try {
          const d = await T.api('/api/telegram/search?q=' + encodeURIComponent(q));
          const users = (d.users || d.results || []).map((u) => ({ handle: u.handle, name: u.display_name || u.handle, id: u.user_id, avatar: u.avatar_url }));
          renderList(users.filter((u) => u.handle && (!T.me || u.id !== T.me.user_id)));
        } catch (e) { /* noop */ }
      }, 250);
    });
    titleIn.addEventListener('input', refresh);
    page.querySelector('[data-cancel]').addEventListener('click', close);
    createBtn.addEventListener('click', async () => {
      if (createBtn.disabled) return;
      createBtn.disabled = true;
      try {
        const r = await T.api('/api/telegram/groups', { method: 'POST', body: { title: titleIn.value.trim(), handles: [...picked.keys()] } });
        close();
        await T.loadChats();
        const c = T.chats.find((x) => Number(x.chat_id) === Number(r.chatId));
        selectTab('chats');
        if (c) T.openChat(c);
      } catch (e) { T.showToast('Не удалось создать группу'); createBtn.disabled = false; }
    });
    setTimeout(() => titleIn.focus(), 380);
  }

  async function openGroupInfo() {
    const chat = T.activeChat;
    const chatId = T.activeChatId;
    if (!chat || !chatId) return;
    let info;
    try { info = await T.api('/api/telegram/chats/' + chatId + '/info'); } catch (e) { T.showToast('Не удалось загрузить группу'); return; }
    const isOwner = info.myRole === 'owner';
    const s = sheet(`<div class="card"><div class="big-ttl">${esc(info.title)}</div><div class="ttl" style="border-bottom:0;padding-top:0">${plural(info.members.length, 'участник', 'участника', 'участников')}</div>
      <div class="scroll">${info.members.map((m) => `<div class="tg-row">${avatarBlock(m.avatar_url, m.display_name, m.user_id, 40)}<div class="tx"><b>${esc(m.display_name || '—')}${m.role === 'owner' ? '<span class="tg-owner">владелец</span>' : ''}</b><small>${m.is_online ? '<span class="tg-link">в сети</span>' : '@' + esc(m.handle || '')}</small></div></div>`).join('')}</div></div>
      <div class="card">${isOwner ? '<button class="opt" data-a="add">Добавить участника</button><button class="opt" data-a="rename">Переименовать</button>' : ''}<button class="opt danger" data-a="leave">Покинуть группу</button></div>
      <div class="card"><button class="opt bold" data-close>Закрыть</button></div>`);
    s.el.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', async () => {
      const a = b.dataset.a;
      s.close();
      try {
        if (a === 'add') {
          const h = await promptSheet('Добавить участника', '@ник');
          if (!h) return;
          await T.api('/api/telegram/chats/' + chatId + '/members', { method: 'POST', body: { handle: h } });
          chat.members_count = (parseInt(chat.members_count, 10) || 0) + 1; T.updateChatHeaderStatus();
          T.showToast('Участник добавлен');
        } else if (a === 'rename') {
          const t = await promptSheet('Название группы', 'Название', info.title);
          if (!t) return;
          await T.api('/api/telegram/chats/' + chatId, { method: 'PATCH', body: { title: t } });
          chat.other_name = t; $('chatHeaderName').textContent = t; T.renderChats();
        } else if (a === 'leave') {
          const ok = await confirmSheet('Покинуть группу «' + info.title + '»?', [{ label: 'Покинуть', value: true, danger: true }]);
          if (!ok) return;
          await T.api('/api/telegram/chats/delete', { method: 'POST', body: { chatIds: [chatId] } });
          T.chats = T.chats.filter((c) => Number(c.chat_id) !== Number(chatId));
          T.goBack('screenChats'); T.renderChats();
        }
      } catch (e) {
        const m = { user_not_found: 'Пользователь не найден', already_member: 'Уже в группе', owner_only: 'Только владелец группы' };
        T.showToast(m[apiErr(e)] || 'Не получилось');
      }
    }));
  }

  // ════════════════════════════════════════════════════════════
  // Меню сообщения
  // ════════════════════════════════════════════════════════════
  let menuOpen = null;
  function closeMenu() {
    if (!menuOpen) return;
    const { bg, menu, clone } = menuOpen;
    menuOpen = null;
    bg.classList.remove('show'); menu.classList.remove('show');
    clone.style.opacity = '0';
    setTimeout(() => { bg.remove(); menu.remove(); clone.remove(); }, 220);
  }
  function openMenu(wrap) {
    const m = wrap._msg;
    if (!m || m.system || !m.id) return;
    closeMenu();
    if (navigator.vibrate) try { navigator.vibrate(8); } catch (e) { /* noop */ }
    const mine = T.me && Number(m.sender_id) === Number(T.me.user_id);
    const bubble = wrap.querySelector('.bubble, .bubble-photo');
    const r = bubble.getBoundingClientRect();
    const bg = document.createElement('div'); bg.className = 'tg-menu-bg';
    const clone = bubble.cloneNode(true); clone.classList.add('tg-menu-msg');
    Object.assign(clone.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', margin: 0 });
    const canEdit = mine && !m.fwd_name && (m.text || m.photo_url) && !m.voice_url && (Date.now() - new Date(m.sent_at).getTime() < 48 * 3600 * 1000);
    const items = [['reply', 'Ответить', ICON.reply]];
    if (canEdit) items.push(['edit', 'Изменить', ICON.edit]);
    if (m.text) items.push(['copy', 'Копировать', ICON.copy]);
    items.push(['forward', 'Переслать', ICON.fwd]);
    items.push(['delete', 'Удалить', ICON.del, 'danger']);
    const menu = document.createElement('div'); menu.className = 'tg-menu';
    menu.innerHTML = items.map(([k, l, ic, cls]) => `<button data-k="${k}" class="${cls || ''}"><span>${l}</span>${ic}</button>`).join('');
    document.body.appendChild(bg); document.body.appendChild(clone); document.body.appendChild(menu);
    const mh = items.length * 46, vw = window.innerWidth, vh = window.innerHeight;
    let top = r.bottom + 8;
    let shift = 0;
    if (top + mh > vh - 20) { // меню не влезает снизу — поднимаем сообщение
      shift = Math.min(r.top - 60, top + mh - (vh - 20));
      top -= shift;
    }
    if (shift > 0) clone.style.transform = `translateY(${-shift}px)`;
    const left = mine ? Math.max(8, r.right - 232) : Math.min(vw - 240, r.left);
    Object.assign(menu.style, { top: top + 'px', left: left + 'px', transformOrigin: (mine ? 'right' : 'left') + ' top' });
    requestAnimationFrame(() => { bg.classList.add('show'); menu.classList.add('show'); });
    menuOpen = { bg, menu, clone };
    bg.addEventListener('click', closeMenu);
    menu.addEventListener('click', (e) => {
      const b = e.target.closest('[data-k]');
      if (!b) return;
      closeMenu();
      msgAction(b.dataset.k, m, wrap);
    });
  }

  async function msgAction(k, m, wrap) {
    if (k === 'reply') { setCtx('reply', m); return; }
    if (k === 'edit') { setCtx('edit', m); return; }
    if (k === 'copy') { copyText(m.text || ''); T.showToast('Текст скопирован'); return; }
    if (k === 'forward') { openForward([m.id]); return; }
    if (k === 'delete') {
      const mine = T.me && Number(m.sender_id) === Number(T.me.user_id);
      const actions = [{ label: 'Удалить у меня', value: 'me', danger: true }];
      if (mine) actions.push({ label: T.activeChat && T.activeChat.kind === 'group' ? 'Удалить у всех' : `Удалить у меня и у ${T.activeChat ? T.activeChat.other_name : 'собеседника'}`, value: 'all', danger: true });
      const v = await confirmSheet('Удалить сообщение?', actions);
      if (!v) return;
      try {
        await T.api('/api/telegram/messages/delete', { method: 'POST', body: { messageIds: [m.id], forAll: v === 'all' } });
        removeMsgEl(m.id);
        T.loadChats();
      } catch (e) { T.showToast('Не удалось удалить'); }
    }
  }
  function removeMsgEl(id) {
    document.querySelectorAll(`#messagesArea .msg-wrap[data-msg-id="${id}"]`).forEach((el) => {
      el.style.transition = 'opacity .2s, transform .25s';
      el.style.opacity = '0'; el.style.transform = 'scale(.85)';
      setTimeout(() => el.remove(), 240);
    });
  }
  function copyText(t) {
    try { navigator.clipboard.writeText(t); return; } catch (e) { /* fallback */ }
    const ta = document.createElement('textarea'); ta.value = t; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) { /* noop */ }
    ta.remove();
  }

  function openForward(messageIds) {
    const chats = T.chats.slice();
    const s = sheet(`<div class="card"><div class="big-ttl">Переслать</div><input class="tg-in" placeholder="Поиск" data-q>
      <div class="scroll" data-list></div></div><div class="card"><button class="opt bold" data-close>Отмена</button></div>`);
    const listEl = s.el.querySelector('[data-list]');
    const render = (q) => {
      const ql = (q || '').toLowerCase();
      const list = chats.filter((c) => !ql || String(c.other_name).toLowerCase().includes(ql) || String(c.other_handle || '').toLowerCase().includes(ql));
      listEl.innerHTML = list.map((c) => `<div class="tg-row" data-to="${c.chat_id}">${avatarBlock(c.other_avatar, c.other_name, c.other_user_id ?? c.chat_id, 40)}<div class="tx"><b>${esc(c.other_name)}</b><small>${c.kind === 'group' ? plural(parseInt(c.members_count, 10) || 0, 'участник', 'участника', 'участников') : '@' + esc(c.other_handle || '')}</small></div></div>`).join('') || '<div class="tg-empty" style="padding:24px">Ничего не найдено</div>';
      listEl.querySelectorAll('[data-to]').forEach((r) => r.addEventListener('click', async () => {
        s.close();
        try {
          await T.api('/api/telegram/messages/forward', { method: 'POST', body: { messageIds, toChatIds: [Number(r.dataset.to)] } });
          T.showToast('Сообщение переслано');
          T.loadChats();
          if (Number(r.dataset.to) === Number(T.activeChatId)) T.syncActiveChatMessages(T.activeChatId);
        } catch (e) { T.showToast('Не удалось переслать'); }
      }));
    };
    render('');
    s.el.querySelector('[data-q]').addEventListener('input', (e) => render(e.target.value));
  }

  // ── ответ / редактирование над полем ввода ────────────────────
  function ensureCtx() {
    let ctx = $('tgComposeCtx');
    if (ctx) return ctx;
    const bar = document.querySelector('#screenChat .msg-input-bar');
    ctx = document.createElement('div'); ctx.id = 'tgComposeCtx'; ctx.className = 'tg-ctx'; ctx.hidden = true;
    bar.parentNode.insertBefore(ctx, bar);
    ctx.addEventListener('click', (e) => {
      if (e.target.closest('[data-x]')) { clearCtx(true); return; }
      if (state.replyTo) jumpTo(state.replyTo.id);
    });
    return ctx;
  }
  function setCtx(kind, m) {
    const ctx = ensureCtx();
    const input = $('msgInput');
    const preview = m.text || (m.photo_url ? 'Фото' : (m.voice_url ? 'Голосовое сообщение' : ''));
    if (kind === 'reply') {
      state.editMsg = null;
      state.replyTo = { id: m.id };
      window.TGX_replyTo = m.id;
      const name = T.me && Number(m.sender_id) === Number(T.me.user_id) ? 'Вы' : (m.sender_name || (T.activeChat && T.activeChat.other_name) || '');
      ctx.innerHTML = `<svg class="lead" width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M10 7L4 12.5 10 18v-3.6c5 0 8.2 1.4 10 5.1-.7-5.2-3.6-9.6-10-10.4V7Z" fill="currentColor"/></svg><div class="bar"></div><div class="tx"><b>В ответ ${esc(name)}</b><span>${esc(preview)}</span></div><button data-x>${ICON.close}</button>`;
    } else {
      state.replyTo = null; window.TGX_replyTo = null;
      state.editMsg = m;
      ctx.innerHTML = `<svg class="lead" width="22" height="22" viewBox="0 0 24 24" fill="none"><path d="M15.5 4.5l4 4L9 19l-5 1 1-5L15.5 4.5Z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg><div class="bar"></div><div class="tx"><b>Редактирование</b><span>${esc(preview)}</span></div><button data-x>${ICON.close}</button>`;
      input.value = m.text || '';
      T.autoGrowInput(input);
    }
    ctx.hidden = false;
    syncInputState();
    setTimeout(() => input.focus({ preventScroll: true }), 50);
  }
  function clearCtx(clearInput) {
    const ctx = $('tgComposeCtx');
    if (ctx) ctx.hidden = true;
    if (state.editMsg && clearInput) { $('msgInput').value = ''; T.autoGrowInput($('msgInput')); }
    state.editMsg = null; state.replyTo = null; window.TGX_replyTo = null;
    syncInputState();
  }
  function jumpTo(id) {
    const el = document.querySelector(`#messagesArea .msg-wrap[data-msg-id="${id}"]`);
    if (!el) { T.showToast('Сообщение выше в истории'); return; }
    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    el.classList.remove('hl'); void el.offsetWidth; el.classList.add('hl');
  }
  // перехват отправки: редактирование
  window.TGX_beforeSend = function (text) {
    if (!state.editMsg) return false;
    const m = state.editMsg;
    const input = $('msgInput');
    clearCtx(false);
    input.value = ''; T.autoGrowInput(input); syncInputState();
    if (text === (m.text || '')) return true;
    T.api('/api/telegram/messages/' + m.id, { method: 'PATCH', body: { text } })
      .then((d) => { replaceMsg(d.message); T.loadChats(); })
      .catch((e) => T.showToast(apiErr(e) === 'edit_window_passed' ? 'Изменять можно 48 часов' : 'Не удалось изменить'));
    return true;
  };
  window.TGX_afterSend = function () {
    const ctx = $('tgComposeCtx');
    if (ctx && state.replyTo) { ctx.hidden = true; state.replyTo = null; }
    window.TGX_replyTo = null;
    setTimeout(syncInputState, 0);
  };
  function replaceMsg(m) {
    const old = document.querySelector(`#messagesArea .msg-wrap[data-msg-id="${m.id}"]`);
    if (!old) return;
    const el = T.buildMessageEl(m, false);
    old.replaceWith(el);
  }

  // ── WS: правки и удаления в реальном времени ──────────────────
  window.TGX_onWS = function (msg) {
    if (msg.type === 'message_edited') {
      if (Number(msg.chatId) === Number(T.activeChatId)) replaceMsg(msg.message);
      T.loadChats();
      return true;
    }
    if (msg.type === 'message_deleted') {
      if (Number(msg.chatId) === Number(T.activeChatId)) (msg.messageIds || []).forEach(removeMsgEl);
      T.loadChats();
      return true;
    }
    return false;
  };

  // ════════════════════════════════════════════════════════════
  // Голосовые сообщения
  // ════════════════════════════════════════════════════════════
  const rec = { media: null, chunks: [], start: 0, timer: null, stream: null, locked: false, cancelled: false, mime: '' };
  function syncInputState() {
    const bar = document.querySelector('#screenChat .msg-input-bar');
    if (!bar) return;
    bar.classList.toggle('empty', !$('msgInput').value.trim() && !state.editMsg);
  }
  function pickMime() {
    if (!window.MediaRecorder) return '';
    for (const t of ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']) {
      try { if (MediaRecorder.isTypeSupported(t)) return t; } catch (e) { /* noop */ }
    }
    return '';
  }
  function recUi(show) {
    let el = $('tgRec');
    const bar = document.querySelector('#screenChat .msg-input-bar');
    if (!el) {
      el = document.createElement('div'); el.id = 'tgRec'; el.className = 'tg-rec';
      el.innerHTML = `<span class="dot"></span><span class="time" id="tgRecTime">0:00</span><span class="hint" id="tgRecHint">Отпустите, чтобы отправить</span><button class="cancel" data-rc="cancel">Отмена</button><button class="send" data-rc="send">${ICON.send}</button>`;
      bar.appendChild(el);
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-rc]');
        if (!b) return;
        stopRec(b.dataset.rc === 'cancel');
      });
    }
    el.classList.toggle('show', show);
    $('tgRecHint').textContent = rec.locked ? '' : 'Отпустите, чтобы отправить';
    el.querySelector('.send').style.display = rec.locked ? '' : 'none';
  }
  async function startRec() {
    if (rec.media) return;
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) { T.showToast('Запись голоса не поддерживается на этом устройстве'); return false; }
    let stream;
    try { stream = await navigator.mediaDevices.getUserMedia({ audio: true }); }
    catch (e) { T.showToast('Нет доступа к микрофону'); return false; }
    rec.stream = stream; rec.chunks = []; rec.cancelled = false; rec.mime = pickMime();
    rec.media = new MediaRecorder(stream, rec.mime ? { mimeType: rec.mime } : undefined);
    rec.media.ondataavailable = (e) => { if (e.data && e.data.size) rec.chunks.push(e.data); };
    rec.media.onstop = onRecStop;
    rec.media.start(250);
    rec.start = Date.now();
    rec.timer = setInterval(() => {
      const s = (Date.now() - rec.start) / 1000;
      const t = $('tgRecTime'); if (t) t.textContent = T.fmtDur(s);
      if (s >= 120) stopRec(false);
    }, 200);
    recUi(true);
    return true;
  }
  function stopRec(cancel) {
    if (!rec.media) return;
    rec.cancelled = !!cancel;
    clearInterval(rec.timer);
    try { rec.media.stop(); } catch (e) { onRecStop(); }
    try { rec.stream.getTracks().forEach((t) => t.stop()); } catch (e) { /* noop */ }
    rec.locked = false;
    recUi(false);
  }
  async function onRecStop() {
    const media = rec.media; rec.media = null;
    if (!media) return;
    const dur = Math.round((Date.now() - rec.start) / 1000);
    if (rec.cancelled || dur < 1 || !rec.chunks.length) { if (!rec.cancelled && dur < 1) T.showToast('Удерживайте кнопку, чтобы записать'); return; }
    const type = (rec.mime || rec.chunks[0].type || 'audio/webm').split(';')[0];
    const blob = new Blob(rec.chunks, { type });
    const chatId = T.activeChatId;
    const replyToId = window.TGX_replyTo || undefined;
    window.TGX_afterSend();
    try {
      const fd = new FormData();
      fd.append('audio', blob, 'voice.' + (type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm'));
      const up = await fetch(T.API_BASE + '/api/upload/audio', { method: 'POST', headers: { Authorization: 'Bearer ' + T.token }, body: fd });
      const ud = await up.json();
      if (!up.ok) throw new Error(ud.error || 'upload');
      const d = await T.api('/api/telegram/chats/' + chatId + '/messages', { method: 'POST', body: { voiceUrl: ud.url, voiceDuration: dur, replyToId } });
      if (Number(chatId) === Number(T.activeChatId)) {
        T.renderedMsgIds.add(d.message.id);
        const area = $('messagesArea');
        area.appendChild(T.buildMessageEl(d.message, true));
        requestAnimationFrame(() => { area.scrollTop = area.scrollHeight; });
      }
      T.loadChats();
    } catch (e) { T.showToast('Не удалось отправить голосовое'); }
  }
  function setupMic() {
    const bar = document.querySelector('#screenChat .msg-input-bar');
    const sendBtn = bar && bar.querySelector('.msg-circle-btn');
    if (!bar || !sendBtn || bar.querySelector('.tg-mic')) return;
    sendBtn.innerHTML = ICON.send;
    const mic = document.createElement('button');
    mic.type = 'button'; mic.className = 'tg-mic'; mic.innerHTML = ICON.mic; mic.setAttribute('aria-label', 'Голосовое сообщение');
    sendBtn.parentNode.insertBefore(mic, sendBtn);
    let downAt = 0, holding = false;
    // Нажали и держим — запись, отпустили — отправка. Быстрый клик (мышь/тап) —
    // запись «с фиксацией»: появляются кнопки «Отмена» и «Отправить».
    mic.addEventListener('pointerdown', async (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      downAt = Date.now(); holding = true;
      try { mic.setPointerCapture(e.pointerId); } catch (er) { /* noop */ }
      rec.locked = false;
      const ok = await startRec();
      if (!ok) holding = false;
      if (ok && !holding) { rec.locked = true; recUi(true); } // отпустили, пока спрашивали доступ
    });
    const up = () => {
      if (!holding) return;
      holding = false;
      if (!rec.media) return;
      if (Date.now() - downAt < 350) { rec.locked = true; recUi(true); return; }
      stopRec(false);
    };
    mic.addEventListener('pointerup', up);
    mic.addEventListener('pointercancel', () => { if (holding) { holding = false; stopRec(true); } });
    const input = $('msgInput');
    input.addEventListener('input', syncInputState);
    input.addEventListener('keydown', (e) => { if (e.key === 'Escape' && (state.editMsg || state.replyTo)) clearCtx(true); });
    syncInputState();
  }

  // Проигрыватель голосовых (один на всё приложение)
  const player = { audio: null, el: null };
  function togglePlay(voiceEl) {
    if (player.el === voiceEl && player.audio) {
      if (player.audio.paused) { player.audio.play(); voiceEl.classList.add('playing'); }
      else { player.audio.pause(); voiceEl.classList.remove('playing'); }
      return;
    }
    if (player.audio) { player.audio.pause(); if (player.el) { player.el.classList.remove('playing'); resetVoice(player.el); } }
    const a = new Audio(voiceEl.dataset.voiceSrc);
    player.audio = a; player.el = voiceEl;
    const prog = voiceEl.querySelector('.voice-prog');
    const wave = voiceEl.querySelector('.voice-wave');
    if (prog && wave && !prog.firstChild) { prog.innerHTML = wave.innerHTML.replace(/<div class="voice-prog"><\/div>/, '').replace(/opacity:[^;"]*/g, ''); prog.style.display = 'flex'; prog.style.alignItems = 'flex-end'; prog.style.gap = '2px'; prog.querySelectorAll('i').forEach((i) => { i.style.opacity = '1'; }); prog.style.width = '0'; }
    const durEl = voiceEl.querySelector('.voice-dur');
    const total = Number(voiceEl.dataset.voiceDur) || 0;
    a.ontimeupdate = () => {
      const d = isFinite(a.duration) && a.duration > 0 ? a.duration : total;
      if (prog && d) prog.style.width = Math.min(100, a.currentTime / d * 100) + '%';
      if (durEl) durEl.textContent = T.fmtDur(a.currentTime);
    };
    a.onended = () => { voiceEl.classList.remove('playing'); resetVoice(voiceEl); player.audio = null; player.el = null; };
    a.onerror = () => { voiceEl.classList.remove('playing'); T.showToast('Не удалось воспроизвести'); };
    a.play().then(() => voiceEl.classList.add('playing')).catch(() => T.showToast('Не удалось воспроизвести'));
  }
  function resetVoice(el) {
    const p = el.querySelector('.voice-prog'); if (p) p.style.width = '0';
    const d = el.querySelector('.voice-dur'); if (d) d.textContent = T.fmtDur(Number(el.dataset.voiceDur) || 0);
  }

  // ════════════════════════════════════════════════════════════
  // Жесты по сообщениям: тап (тач) / правый клик (мышь) / долгое нажатие
  // ════════════════════════════════════════════════════════════
  function setupMessageGestures() {
    const area = $('messagesArea');
    if (!area || area._tgx) return;
    area._tgx = true;
    let lp = null, lpFired = false, startX = 0, startY = 0, lastType = 'mouse';
    area.addEventListener('pointerdown', (e) => {
      const wrap = e.target.closest('.msg-wrap');
      lpFired = false;
      lastType = e.pointerType || 'mouse';
      if (!wrap || e.target.closest('.voice-play, .msg-reply')) return;
      startX = e.clientX; startY = e.clientY;
      if (e.pointerType !== 'mouse') {
        lp = setTimeout(() => { lpFired = true; swallowClick = true; openMenu(wrap); }, 420);
      }
    });
    area.addEventListener('pointermove', (e) => {
      if (lp && (Math.abs(e.clientX - startX) > 8 || Math.abs(e.clientY - startY) > 8)) { clearTimeout(lp); lp = null; }
    });
    const clearLp = () => { clearTimeout(lp); lp = null; };
    // Меню после долгого нажатия появляется ПОД пальцем. Когда палец отпускают,
    // браузер шлёт click — раньше он попадал по пункту меню (например «Удалить»)
    // или по фону и сразу закрывал меню. Глушим ровно этот один click.
    let swallowClick = false;
    window.addEventListener('click', (e) => { if (swallowClick) { swallowClick = false; e.stopPropagation(); e.preventDefault(); } }, true);
    window.addEventListener('pointerup', () => { if (swallowClick) setTimeout(() => { swallowClick = false; }, 450); }, true);
    area.addEventListener('pointerup', clearLp);
    area.addEventListener('pointercancel', clearLp);
    area.addEventListener('contextmenu', (e) => {
      const wrap = e.target.closest('.msg-wrap');
      if (!wrap) return;
      e.preventDefault();
      if (!lpFired) openMenu(wrap);
    });
    area.addEventListener('click', (e) => {
      const play = e.target.closest('.voice-play');
      if (play) { togglePlay(play.closest('.voice')); return; }
      const rq = e.target.closest('.msg-reply');
      if (rq) { jumpTo(rq.dataset.replyTo); return; }
      if (lpFired) { lpFired = false; return; }
      // Тап пальцем по сообщению — меню (как в Telegram для iOS); мышью — только правый клик.
      const wrap = e.target.closest('.msg-wrap');
      if (wrap && lastType !== 'mouse' && !e.target.closest('img')) openMenu(wrap);
    });
    // колесо мыши закрывает меню, а не прокручивает «под» ним
    window.addEventListener('wheel', () => closeMenu(), { passive: true });
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeMenu(); });
  }

  // ════════════════════════════════════════════════════════════
  // Инициализация
  // ════════════════════════════════════════════════════════════
  function init() {
    T = window.TGX;
    if (!T || init.done) return;
    init.done = true;
    window.TGX_filter = (c) => (state.view === 'archive' ? !!c.archived : !c.archived);
    window.TGX_afterRenderChats = afterRenderChats;
    window.TGX_onChatClick = onChatClick;
    window.TGX_openGroupInfo = openGroupInfo;
    window.TGX_onOpenChat = () => { clearCtx(true); closeMenu(); };

    $('tgEditBtn').addEventListener('click', () => {
      if (state.editing) setEditing(false);
      else if (state.view === 'archive') setView('main');
      else setEditing(true);
    });
    $('tgComposeBtn').addEventListener('click', async () => {
      const v = await confirmSheet('', [{ label: 'Новое сообщение', value: 'dm' }, { label: 'Новая группа', value: 'group' }]);
      if (v === 'dm') T.showNewChat();
      if (v === 'group') openGroupCreate();
    });
    $('tgNewGroupBtn').addEventListener('click', openGroupCreate);
    document.querySelectorAll('[data-tg-act]').forEach((b) => b.addEventListener('click', () => { if (!b.disabled) runAction(b.dataset.tgAct); }));
    document.querySelectorAll('[data-tg-tab]').forEach((b) => b.addEventListener('click', () => selectTab(b.dataset.tgTab)));
    window.addEventListener('resize', moveIndicator);
    setTimeout(moveIndicator, 60);
    setTimeout(moveIndicator, 600);
    setupMic();
    setupMessageGestures();
    updateActions();
    T.renderChats();
  }
  if (window.TGX) init(); else window.addEventListener('tgx-ready', init);
})();
