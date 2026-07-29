/**
 * The dashboard, as one string.
 *
 * Inlined rather than served from an assets binding so `wrangler deploy` is a
 * single command with nothing else to configure.
 *
 * Design rule: the missing signals are as prominent as the present ones. A
 * scanner that shows six signals in colour and hides the two it does not have
 * is lying by layout.
 */

export const DASHBOARD = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Momentum</title>
<style>
  :root{
    --bg:#0b0d10; --panel:#12161b; --line:#222a33; --ink:#e6edf3;
    --dim:#8b98a5; --good:#3fb950; --warn:#d29922; --bad:#f85149; --acc:#58a6ff;
    font-synthesis:none;
  }
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--ink);
    font:14px/1.55 ui-monospace,SFMono-Regular,Menlo,monospace;padding:20px}
  header{display:flex;flex-wrap:wrap;gap:14px;align-items:baseline;
    border-bottom:1px solid var(--line);padding-bottom:12px;margin-bottom:18px}
  h1{font-size:16px;margin:0;letter-spacing:.14em;text-transform:uppercase}
  .clock{color:var(--dim)}
  button{background:var(--panel);color:var(--ink);border:1px solid var(--line);
    padding:6px 12px;border-radius:6px;cursor:pointer;font:inherit}
  button:hover{border-color:var(--acc)}
  .card{background:var(--panel);border:1px solid var(--line);border-radius:8px;
    padding:14px 16px;margin-bottom:12px}
  .sym{font-size:17px;font-weight:600;letter-spacing:.05em}
  .row{display:flex;justify-content:space-between;gap:16px;align-items:baseline}
  .sig{display:grid;grid-template-columns:150px 1fr;gap:6px 12px;margin-top:10px}
  .sig .l{color:var(--dim)}
  .na{color:var(--warn)}
  .bar{height:3px;background:var(--line);border-radius:2px;overflow:hidden;margin-top:3px}
  .bar i{display:block;height:100%;background:var(--acc)}
  .banner{border:1px solid var(--warn);border-radius:8px;padding:12px 16px;
    margin-bottom:14px;color:var(--warn)}
  .banner b{color:var(--ink)}
  .dropped{color:var(--dim);font-size:12.5px;margin-top:8px}
  .block{color:var(--bad)}
  .foot{color:var(--dim);font-size:12px;margin-top:24px;border-top:1px solid var(--line);padding-top:12px}
  a{color:var(--acc)}
  pre{white-space:pre-wrap;word-break:break-word;margin:0}
</style>
</head>
<body>
<header>
  <h1>Momentum</h1>
  <span class="clock" id="clock">loading…</span>
  <span style="flex:1"></span>
  <button onclick="load(false)">refresh</button>
  <button onclick="load(true)">force fresh scan</button>
</header>

<div id="feeds"></div>
<div id="out">scanning…</div>

<div class="foot">
  Not financial advice. This tells you where to look, never what to buy.<br>
  Halal readings are instrumentation, not a fatwa — cross-check anything borderline
  against Zoya or Musaffa and a qualified scholar.
</div>

<script>
const $ = (id) => document.getElementById(id);

async function load(fresh){
  $('out').textContent = fresh ? 'running a live scan…' : 'loading…';
  try{
    const [h, s] = await Promise.all([
      fetch('/api/health').then(r=>r.json()),
      fetch('/api/scan' + (fresh?'?fresh=1':'')).then(r=>r.json())
    ]);
    renderHealth(h); renderScan(s);
  }catch(e){
    $('out').innerHTML = '<div class="card block">scan failed: '+esc(e.message)+'</div>';
  }
}

function renderHealth(h){
  $('clock').textContent = h.clock.etDate + '  ' + fmtEt(h.clock.etMinutes) + ' ET  ('
    + h.clock.ukTime + ' UK)  —  ' + h.clock.session;

  const off = (h.unavailable||[]);
  const av = h.alphaVantage||{};
  $('feeds').innerHTML = off.length ? (
    '<div class="banner"><b>SIGNALS UNAVAILABLE THIS RUN</b><br>' +
    off.map(u=>'· '+esc(u.signal)+' — '+esc(u.reason)).join('<br>') +
    '<br><br>Alpha Vantage budget: ' + (av.left??'?') + ' of ' + (av.budget??'?') + ' calls left today.' +
    '</div>') : '';
}

function renderScan(s){
  if(s.error){ $('out').innerHTML='<div class="card block">'+esc(s.error)+'</div>'; return; }
  let html = '';
  if(s.note) html += '<div class="card"><b>'+esc(s.note)+'</b><br>' +
    '<span class="dropped">Nothing worth hunting is a real answer, not a failure.</span></div>';

  (s.ranked||[]).forEach((r,i)=>{
    const c = r.candidate, p = r.panel;
    html += '<div class="card">'
      + '<div class="row"><span class="sym">'+(i+1)+'. '+esc(r.symbol)+'</span>'
      + '<span>'+ (c.quote ? '$'+c.quote.price.toFixed(4)+'  '+sgn(c.quote.changePct)+'%' : '—') +'</span></div>'
      + '<div class="dropped">'+esc(c.fundamentals?.companyName||'')+'  ·  score '
      + p.compositeScore + '/100  ·  coverage ' + p.coveragePct + '%</div>'
      + '<div class="sig">'
      + (p.readings||[]).map(x =>
          x.state==='ok'
            ? '<span class="l">'+esc(label(x.id))+'</span><span>'+esc(x.display)
              +'<span class="bar"><i style="width:'+x.strength+'%"></i></span></span>'
            : '<span class="l">'+esc(label(x.id))+'</span><span class="na">UNAVAILABLE — '+esc(x.reason)+'</span>'
        ).join('')
      + '</div>'
      + '<div style="margin-top:10px"><button onclick="deep(\\''+esc(r.symbol)+'\\')">deep dive</button></div>'
      + '<div id="d-'+esc(r.symbol)+'"></div>'
      + '</div>';
  });

  if((s.dropped||[]).length){
    html += '<div class="card"><b>DROPPED</b><div class="dropped">'
      + s.dropped.slice(0,40).map(d=>esc(d.symbol)+' — '+esc(d.reason)).join('<br>')
      + (s.dropped.length>40 ? '<br>… and '+(s.dropped.length-40)+' more' : '')
      + '</div></div>';
  }
  $('out').innerHTML = html || '<div class="card">no names.</div>';
}

async function deep(sym){
  const el = $('d-'+sym);
  el.innerHTML = '<div class="dropped">researching '+esc(sym)+'…</div>';
  const d = await fetch('/api/deep/'+encodeURIComponent(sym)).then(r=>r.json());
  if(d.error){ el.innerHTML='<div class="block">'+esc(d.error)+'</div>'; return; }

  let h = '<div style="margin-top:12px;border-top:1px solid var(--line);padding-top:10px">';
  if((d.blocks||[]).length){
    h += '<div class="block"><b>BLOCKED — '+d.blocks.length+'</b><br>'
      + d.blocks.map(b=>'· '+esc(b.message)+'<br><span class="dropped">   '+esc(b.evidence)+'</span>').join('<br>')
      + '</div>';
  } else {
    h += '<div style="color:var(--good)"><b>no hard blocks</b></div>';
  }

  const sc = d.scoreResult||{};
  h += '<div style="margin-top:10px"><b>SCORE '+sc.total+'/100 — '+esc(sc.read||'')+'</b>'
    + '<div class="sig">' + (sc.lines||[]).map(l =>
        '<span class="l">'+esc(l.label)+'</span><span>'+l.points+'/'+l.max+'  '+esc(l.note)+'</span>'
      ).join('') + '</div></div>';

  const sv = d.survival||{};
  h += '<div style="margin-top:10px"><b>SURVIVAL</b><div class="sig">'
    + '<span class="l">Cash</span><span>'+money(sv.cash)+'</span>'
    + '<span class="l">Burn / quarter</span><span>'+money(sv.quarterlyBurn)+'</span>'
    + '<span class="l">Runway</span><span>'+(sv.runwayMonths!=null?sv.runwayMonths.toFixed(0)+' months':'unknown')+'</span>'
    + '<span class="l">Accum. deficit</span><span>'+money(sv.accumulatedDeficit)+'</span>'
    + '</div>'
    + (sv.notes||[]).map(n=>'<div class="dropped">· '+esc(n)+'</div>').join('')
    + '</div>';

  const hl = d.candidate?.halal;
  h += '<div style="margin-top:10px"><b>HALAL — '+(hl?esc(hl.verdict.toUpperCase()):'NOT SCREENED')+'</b>'
    + (hl ? '<div class="dropped">'+hl.reasons.map(esc).join('<br>')+'</div>' : '')
    + '</div>';

  if((d.gaps||[]).length){
    h += '<div style="margin-top:10px" class="na"><b>COULD NOT ESTABLISH</b><div class="dropped na">'
      + d.gaps.map(esc).join('<br>')+'</div></div>';
  }
  h += '<div class="dropped" style="margin-top:8px">Alpha Vantage calls left today: '+(d.avCallsLeft??'?')+'</div>';
  h += '</div>';
  el.innerHTML = h;
}

const LABELS = {price:'Live price',rvol:'Relative volume',float:'Float',catalyst:'Catalyst',
  dilution:'Dilution',social:'Social accel.',shortInterest:'Short interest',clock:'The clock',sympathy:'Sympathy'};
const label = (id)=>LABELS[id]||id;
const esc = (s)=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const sgn = (n)=>(n>=0?'+':'')+Number(n).toFixed(2);
const fmtEt = (m)=>String(Math.floor(m/60)).padStart(2,'0')+':'+String(m%60).padStart(2,'0');
const money = (n)=> n==null ? 'unknown' : (n<0?'-':'')+'$'+Math.abs(n).toLocaleString(undefined,{maximumFractionDigits:0});

load(false);
setInterval(()=>load(false), 60000);
</script>
</body>
</html>`;
