/** Styles of the Class music screen (web). Colours follow the page's theme. */
export const CLASS_MUSIC_CSS = `
.cm{--bg:light-dark(#FAFAF7,#141416);--ink:light-dark(#141416,#FAFAF7);--mut:light-dark(#5F5E5A,#B3B1AC);--line:light-dark(#CFCCC4,#46464C);--card:light-dark(#FFFFFF,#1F1F23);--acc:#D9290F;background:var(--bg);color:var(--ink);font:400 17px/1.45 Inter,"Helvetica Neue",system-ui,sans-serif;min-height:100%}
.cm *{box-sizing:border-box;min-width:0}
.cm button,.cm textarea,.cm input,.cm select{font:inherit;color:inherit}
.cm button{cursor:pointer;min-height:44px;border-radius:8px;touch-action:manipulation}
.cm button:disabled{cursor:default;opacity:.55}
.cm :focus-visible{outline:3px solid var(--ink);outline-offset:3px}
.cm a{color:inherit}
.cm h2{font-weight:800;font-size:22px;line-height:1.15;letter-spacing:-.02em;margin:0 0 12px}
.cm-stage{color:var(--on);background:var(--now);transition:background-color .12s linear}
.cm-stage :focus-visible{outline-color:var(--on)}
.cm-in{max-width:1240px;margin:0 auto;padding:0 32px}
.cm-stage .cm-in{min-height:min(74svh,680px);display:flex;flex-direction:column;padding-top:18px;padding-bottom:24px}
.cm-bar{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:44px}
.cm-logo{font-weight:800;font-size:28px;line-height:1;letter-spacing:-.03em}
.cm-back{background:none;border:0;padding:0 8px 0 0;font-weight:600}
.cm-of{font-weight:600;text-align:right}
.cm-mid{flex:1;display:flex;flex-direction:column;justify-content:center;padding:12px 0}
.cm-name{font-weight:800;font-size:clamp(34px,6vw,76px);line-height:1;letter-spacing:-.03em;overflow-wrap:anywhere;margin:0}
.cm-digits{font:700 clamp(104px,25vw,300px)/.95 "JetBrains Mono",ui-monospace,monospace;letter-spacing:-.07em;margin-left:-.04em;font-variant-numeric:tabular-nums}
.cm-digits.long{font-size:clamp(76px,18vw,230px)}
.cm-next{font-weight:600;font-size:20px;min-height:1.45em}
.cm-ctl{display:flex;flex-wrap:wrap;gap:12px;margin-top:8px}
.cm-ctl button{font-weight:600;font-size:18px;padding:0 22px;min-height:56px;background:none;border:2px solid var(--on)}
.cm-ctl .cm-play{background:var(--on);color:var(--now);border-color:var(--on);font-size:22px;min-width:150px}
.cm-line{position:relative;display:flex;height:72px;cursor:pointer;background:var(--bg);touch-action:pan-y;border-block:3px solid var(--bg)}
.cm-line:focus-visible{outline-offset:-4px;z-index:1}
.cm-line i{display:block;height:100%;border-right:1px solid var(--bg)}
.cm-line i[data-k=rest]{height:55%;align-self:flex-end}.cm-line i[data-k=warmup],.cm-line i[data-k=cooldown]{height:75%;align-self:flex-end}
.cm-head{position:absolute;top:-3px;bottom:-3px;left:0;width:4px;margin-left:-2px;background:var(--ink);box-shadow:0 0 0 2px var(--bg);pointer-events:none}
.cm-key{display:flex;flex-wrap:wrap;gap:6px 20px;padding-top:12px;color:var(--mut);font-size:16px}
.cm-key span{display:flex;align-items:center;gap:8px}.cm-key i{width:14px;height:14px;border-radius:3px}
.cm-set{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:44px 64px;padding-top:36px;padding-bottom:64px}
.cm-set textarea{display:block;width:100%;min-height:128px;resize:vertical;background:var(--card);border:2px solid var(--line);border-radius:8px;padding:14px;font-size:18px;line-height:1.45}
.cm-set textarea:focus{border-color:var(--ink);outline:0}
.cm-chips{display:flex;flex-wrap:wrap;gap:10px}
.cm-chips button,.cm-act button{background:none;border:2px solid var(--line);padding:0 16px;font-weight:600}
.cm-chips button:hover,.cm-act button:hover{border-color:var(--ink)}
.cm-chips button[aria-pressed=true]{background:var(--ink);border-color:var(--ink);color:var(--bg)}
.cm-chips.nums button{min-width:48px;padding:0 10px;font-variant-numeric:tabular-nums}
.cm-under{margin-top:14px}
.cm-notes{margin:14px 0 0;padding:0;list-style:none;display:grid;gap:6px}
.cm-notes li{padding-left:16px;border-left:4px solid var(--line)}.cm-notes li.bad{border-color:var(--acc);font-weight:600}
.cm-sum{margin:14px 0 0;font-weight:600}
.cm-help{color:var(--mut);margin:0 0 14px}
.cm-act{display:flex;flex-wrap:wrap;gap:10px}
.cm-msg{margin:12px 0 0;min-height:1.45em}
.cm-group+.cm-group{margin-top:36px}
.cm-wide{grid-column:1/-1;grid-row:2}
.cm-open,.cm-edit>button,.cm-tools button{background:none;border:2px solid var(--line);padding:0 16px;font-weight:600}
.cm-open:hover,.cm-edit button:hover:not(:disabled){border-color:var(--ink)}
.cm-check{margin-top:16px;padding:16px 18px;border:3px solid var(--acc);border-radius:8px;background:var(--card)}
.cm-check p{margin:0}.cm-check p+ul,.cm-check ul+p{margin-top:8px}.cm-check ul{margin:8px 0 0;padding-left:20px}.cm-check .cm-act{margin-top:14px}.cm-check .cm-act+p{margin-top:12px}
.cm-act .cm-main{background:var(--acc);border-color:var(--acc);color:#fff}
.cm-edit{margin-top:18px}
.cm-tools{display:flex;flex-wrap:wrap;gap:12px;justify-content:space-between;align-items:center}
.cm-rep{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
.cm input,.cm select{min-height:44px;background:var(--card);border:2px solid var(--line);border-radius:8px;padding:0 10px;width:100%}
.cm input:focus,.cm select:focus{border-color:var(--ink)}
.cm input[aria-invalid=true]{border-color:var(--acc)}
.cm input.cm-num{width:58px;text-align:center}
.cm-bad{margin:10px 0;min-height:1.45em;font-weight:600}
.cm-rows{list-style:none;margin:0 0 14px;padding:0}
.cm-rows li{display:grid;grid-template-columns:44px minmax(0,1fr) 104px 150px auto;gap:8px;align-items:center;padding:6px 0;border-top:1px solid var(--line)}
.cm-rows li.now{box-shadow:-10px 0 0 -4px var(--ink)}
.cm-no{display:grid;place-items:center;height:44px;border-radius:8px;font-weight:600;font-variant-numeric:tabular-nums}
.cm-len{text-align:right;font-variant-numeric:tabular-nums}
.cm-acts{display:flex;gap:4px}.cm-acts button{width:44px;display:grid;place-items:center;background:none;border:2px solid transparent;padding:0}
.cm-ask{display:flex;flex-wrap:wrap;align-items:center;gap:6px 14px;min-height:78px;font-weight:600;font-size:19px}
.cm-ask small{flex:1 0 100%;font-size:15px;font-weight:400}
.cm-yn{display:flex;gap:10px}.cm-yn button{min-width:68px;background:none;border:2px solid var(--on);font-weight:600}.cm-yn button[aria-pressed=true]{background:var(--on);color:var(--now)}
@media(max-width:820px){.cm-wide{grid-row:auto}.cm-rows li{display:flex;flex-wrap:wrap}.cm-no{width:44px}.cm input.cm-label{width:0;flex:1 1 calc(100% - 156px)}.cm input.cm-len{width:96px}.cm-rows select{flex:1;width:0}.cm-ask{min-height:110px}.cm-in{padding:0 18px}.cm-stage .cm-in{min-height:min(78svh,620px);padding-top:10px;padding-bottom:18px}.cm-set{grid-template-columns:minmax(0,1fr);gap:36px;padding-top:28px;padding-bottom:40px}.cm-ctl .cm-play{flex:1 0 100%}.cm-ctl button{flex:1 0 40%;padding:0 10px}.cm-line{height:64px}.cm-digits{font-size:min(40vw,24svh)}.cm-digits.mid{font-size:min(32vw,24svh)}.cm-digits.long{font-size:22vw}}
@media(prefers-reduced-motion:reduce){.cm-stage{transition:none}}
`;
