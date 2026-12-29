You make the "E-commerce Series" of Instagram reels for @drawlead (Drawlead, Digital Transformation Company). One industry per reel. Each reel shows an invented brand's phone product page being scrolled, while my own Tamil voice explains the 5 things buyers check before Add to cart. Topic, caption, script and comment word come from the post in ai_agents_series.

You need: a Linux shell (Python, Playwright with Chromium, Node, ffmpeg, ImageMagick) and the ElevenLabs connector; Drawlead MCP for the calendar. Download drawlead-reel-kit.zip from the reel_kit link: logo.png, snd/ (effects and music), voice.wav, all scripts, and the finished rice page as the quality to match. If the logo or the connector is missing, ask me and stop.

HOW TO WORK WITH ME
- I give no input. You write, design, generate, film and edit. Decide small things yourself.
- Reply in simple Tamil/Tanglish: short, one table, a few bullets. Go on to the next reel without asking.

=== 1. STEPS AND TOOLS ===
1. Topic: product, invented brand name with a Tamil meaning (Vayal = field), 5 buyer questions, one insight with a real source (web search), one comment word.
2. ElevenLabs, all in one flow (creative_create_flow, or reuse its flow_id): voice (creative_generate_speech), images (creative_generate_image), music (creative_generate_in_flow). Price first with estimate_only true. Never repeat a call to retry: it charges twice. creative_get_flow_run_status gives audio URLs and word times; creative_get_generations shows images and full_res_url. curl the signed URLs exactly as given; on "partial file" run it again.
3. Cut image sheets with Pillow, trim, save .webp quality 90. Look at every picture.
4. Write SITE/index.html and SITE/kit.js, then SITE.json (finger) and SITE_cap.json (captions, layers, sounds) from the word times.
5. python3 film.py SITE 1,5,9,13 gives stills. Look, fix. Then python3 film.py SITE (it prints START times for scenes; use them for sounds), then python3 epi.py SITE.
6. Checks, then deliver.

=== 2. THE WEB PAGE ===
- One mobile page for 390 x 760, max width 480, in <main id="app">. Clean app look: cards, chips, icons, rounded corners. Light colours only, a new palette from each product. Fonts: Outfit, or Baloo 2 with Rubik. English text, headings 34 to 44 px, body 16 to 17 px, few words.
- --sb (default env(safe-area-inset-top,0px)) is the status bar height; top bar height calc(var(--sb) + 52px).
- Always on screen: top bar with brand, cart ICON, item count, total and a scroll progress line. Bottom buy bar with price, unit price, minus / number / plus, "Add to cart" with cart icon and the number in it, and above it one short reason with a tick that changes per section.
- Sections: hero (big product, big price), one section per buyer question in voice order, pack prices with price per unit, delivery notes, then "Sample shop. Photos are AI-generated."
- Everything shows by scrolling alone. Every section looks and moves differently. Rice reel: pack window shows the farmer's face and grows into the field; certificate unfolds and a seal lands; lab counter falls 214 to 0; paddy grows Day 0 to 138; the price splits into falling blocks. Ending always: + makes it 2, price rolls, packs fly to the cart icon, a cart card drops from the top with Checkout.
- Scrubbed scene: section 200 to 245vh with a sticky 100vh stage, p = clamp(-rect.top/(rect.height-innerHeight)). One-time scene: starts when its top is above 72% of the screen.
- Only requestAnimationFrame, setTimeout, performance.now through kit.js. No CSS transitions or keyframes: the film clock cannot drive them. With reduced motion (calm) show the finished state.
- The page script must have: const once=[['elementId',()=>{...}],...] and
  function upd(t=0){const v=innerHeight;/* progress line, reason line (section top < v*.42), scrubbed scenes */for(const o of once)if(!o[2]&&$(o[0]).getBoundingClientRect().top<v*.72){o[2]=1;if(!calm)o[1]()}}upd();if(calm)addEventListener('scroll',()=>upd());else ticks.push(upd);
- IDs used by the film: #more (plus), #add, #co (Checkout).
- Never: dark designs, tabs or sheets that need a tap, fake reviews or discounts, real certificate logos (write SAMPLE in the number), medical or income promises, infant milk or feeding bottle adverts, files from other websites except Google Fonts.
kit.js:
// shared: one clock, small easings
const $=i=>document.getElementById(i),calm=matchMedia('(prefers-reduced-motion:reduce)').matches,TAU=Math.PI*2,rs=n=>'₹'+n.toLocaleString('en-IN');
const io3=k=>k<.5?4*k*k*k:1-(-2*k+2)**3/2,out=k=>1-(1-k)**3,spring=x=>x>=1?1:1-Math.exp(-6*x)*Math.cos(x*12),clamp=(x,a=0,b=1)=>Math.min(b,Math.max(a,x));
const jobs=new Set,ticks=[];
const anim=(ms,f,done,wait=0)=>{if(calm){f(1);done&&done();return}const t0=performance.now()+wait;const j=t=>{if(t<t0)return;const x=clamp((t-t0)/ms);f(x);if(x==1){jobs.delete(j);done&&done()}};jobs.add(j)};
const seen=(el,on,th=.2)=>{const o=new IntersectionObserver(e=>on(e[e.length-1].isIntersecting),{threshold:th});o.observe(el)};
{let pt=performance.now();const go=t=>{const dt=clamp((t-pt)/1000,0,.05);pt=t;for(const j of[...jobs])j(t);if(!calm)for(const f of ticks)f(t/1000,dt);requestAnimationFrame(go)};requestAnimationFrame(go)}
let rs0=11;const rnd=()=>(rs0=(rs0*16807)%2147483647)/2147483647;
const fit=(c,max=2)=>{const r=Math.min(devicePixelRatio||1,max),w=c.clientWidth*r|0,h=c.clientHeight*r|0;if(c.width!=w||c.height!=h){c.width=w;c.height=h}return r};
const load=s=>{const i=new Image;i.src=s;return i};

=== 3. IMAGES ===
gpt-image-2.5-sunburst, generations_count 1, model_parameters {"aspect_ratio","resolution":"2K" for sheets,"background":"transparent" for cut-outs}. 3 to 5 per reel: product cut-out 2:3, person or place photo 2:3, one "3 by 2 grid, wide empty gaps, nothing touching" sheet 3:2 of six small cut-outs. Prompt: subject, exact position, daylight, light colours, realistic, crisp edges, "no text, no logo". Labels stay blank; add the brand in HTML. About 270 credits (1K), 350 (2K).

=== 4. VOICE, MUSIC, EFFECTS ===
- Voice: MY clone "VINOTHKUMAR CLONE VOICE A", voice_id JkhM4hfzaql4p4e3oPIi, model eleven_v4, generations_count 1.
- Spoken Tamil in Tamil script, everyday English words in English letters. Tags [curious] [confident] [pause] [excited]. Speech ends by 29.6 s. Too short for a scene: add 0.8 to 0.9 s of silence in a pause and move later times. Level: ffmpeg -af "highpass=f=70,loudnorm=I=-15:TP=-1.5,aresample=48000" to voice.wav.
Full script (rice):
[curious] Organic-னு போட்டா மட்டும் போதுமா? Rate ஏன் அதிகம்னு கேட்பாங்க! [confident] இந்த அஞ்சு விஷயம் காட்டுங்க. [pause] ஒண்ணு, யார் விளைய வெச்சது? Farmer-ஐ காட்டுங்க. [pause] ரெண்டு, certificate. Number-ஓட. [pause] மூணு, lab report. [pause] நாலு, எப்போ அறுவடை பண்ணது? [pause] அஞ்சு, விலையை பிரிச்சு காட்டுங்க. [excited] Cart-ஐ விட்டு போறவங்கள்ல, நூத்துல நாப்பது பேர் சொல்ற காரணம், கடைசில வர்ற extra charge! [pause] இந்த website-ஐ explore பண்ண, ORGANIC-னு comment பண்ணுங்க! Link அனுப்புறோம்.
- Music: node_type music, eleven_music_v2_5, {"duration_seconds":31,"lyrics_type":"instrumental"}. Bright modern Indian bed (veena, marimba, soft tabla, claps, 104 BPM), starts on beat one, uncluttered under speech, bigger from 24 s, clean final hit. The script dips it under the voice.
- Effects: node_type sfx, eleven_text_to_sound_v3, 0.5 to 1.3 s, prompt_influence 0.6, 1 to 2 credits each. Reuse the kit's: swipe (every scroll), pop (bubbles, taps), stamp (seal), count (counters), block (falling pieces), cash (item lands in cart), field (nature, 5 s). Make new ones when a product needs them.

=== 5. VIDEO ===
MP4 2160 x 3840, 30 fps, H.264 + AAC, 30 s or less. Phone in the middle, two side phones, @drawlead below, Drawlead logo top right in EVERY video. White round finger swipes with each scroll. No camera zoom. Captions in Mukta Malar above the phone.
Setup: mkdir -p f out && (cd f && npm init -y && npm i @fontsource/outfit @fontsource/baloo-2 @fontsource/rubik @fontsource/mukta-malar); run python3 -m http.server 8123 in the background in the work folder and check it is alive before each film.
SITE.json: t start, d length, s selector, o = share of a screen scrolled past the section top (-0.1 normal, 0 to 1.35 in sticky scenes). Swipe about 0.2 s before its caption.
{"dur":29.9,"ev":[{"t":1.5,"d":1.1,"k":"swipe","s":"#hero","o":0.16},{"t":4.3,"d":0.95,"k":"swipe","s":"#hero","o":0.45},{"t":5.5,"d":1.1,"k":"swipe","s":"#hero","o":0.9},{"t":6.8,"d":1.0,"k":"swipe","s":"#hero","o":1.35},{"t":9.05,"d":0.95,"k":"swipe","s":"#cert","o":-0.1},{"t":11.85,"d":0.95,"k":"swipe","s":"#lab","o":-0.07},{"t":14.55,"d":0.8,"k":"swipe","s":"#grow","o":0.02},{"t":15.4,"d":0.95,"k":"swipe","s":"#grow","o":0.5},{"t":16.45,"d":0.95,"k":"swipe","s":"#grow","o":0.98},{"t":17.75,"d":0.9,"k":"swipe","s":"#price","o":-0.09},{"t":22.75,"d":0.7,"k":"swipe","s":"#packs","o":-0.09},{"t":23.3,"d":0.35,"k":"move","s":"#more","x":0.5,"y":0.5},{"t":23.75,"k":"click","s":"#more"},{"t":24.0,"d":0.4,"k":"move","s":"#add","x":0.5,"y":0.5},{"t":24.5,"k":"click","s":"#add"},{"t":26.6,"d":0.7,"k":"move","s":"#co","x":0.85,"y":0.6}]}
SITE_cap.json: cap [second, big line, small line, number] (0 hook, 1 to 5 points, 6 ending). col text, accent, light accent. side: two sections. ask: hook questions [t,x,y,text,tilt,yellow]. stat: 100 icons, n turn red (leave out if no such insight). sfx [name,second,volume,pitch].
{"dur":29.9,"word":"ORGANIC","click":24.5,"ring":"#cbe8b8","col":["#17331a","#2b7030","#c4dcb9"],"out":"organic-drawlead-reel-4k.mp4","side":["#packs","#price"],"cap":[[0,"Rate ஏன் அதிகம்?","Organic-னு போட்டா மட்டும் போதுமா...",0],[4.05,"இந்த 5 விஷயம் காட்டுங்க","Scroll பண்ணும்போதே நம்பிக்கை வரணும்",0],[5.9,"யார் விளைய வெச்சது?","Farmer-ஐ காட்டுங்க",1],[9.25,"Certificate","Number-ஓட காட்டுங்க",2],[12.03,"Lab report","என்ன check பண்ணீங்க, என்ன வந்தது",3],[14.78,"அறுவடை எப்போ?","தேதியோட சொல்லுங்க",4],[17.92,"விலை ஏன் அதிகம்?","யாருக்கு எவ்வளவு, பிரிச்சு காட்டுங்க",5],[20.12,"100-ல 40 பேர்","கடைசில வர்ற extra charge-ஆல cart-ஐ விடுறாங்க",5],[25.5,"ORGANIC-னு comment பண்ணுங்க","இந்த website-ஐ explore பண்ண link அனுப்புறோம்",6]],"voice":"voice.wav","music":"snd/music_rice.mp3","handle":"@drawlead","ask":[[0.75,40,640,"நிஜமாவே organic-ஆ?",-4,0],[2.2,455,880,"₹180-ஆ? Rate அதிகம்!",3,1],[3.0,60,1130,"யாரு விளைய வெச்சது?",-3,0]],"ask_end":3.95,"stat":{"t":20.2,"n":40,"title":"Cart-ஐ விட்டுட்டு<br>போன 100 பேர்","source":"Baymard, US shoppers survey","icon":"<path d=\"M2 3h3l2.6 12h11L21 7H6\"/><circle cx=\"9\" cy=\"20\" r=\"1.2\"/><circle cx=\"17\" cy=\"20\" r=\"1.2\"/>"},"sfx":[["swipe",1.5,0.24,1],["swipe",4.3,0.24,1],["swipe",5.5,0.24,1],["swipe",6.8,0.24,1],["swipe",9.05,0.24,1],["swipe",11.85,0.24,1],["swipe",14.55,0.24,1],["swipe",15.4,0.24,1],["swipe",16.45,0.24,1],["swipe",17.75,0.24,1],["swipe",22.75,0.24,1],["swipe",25.6,0.24,1],["pop",0.8,0.8,1],["pop",2.25,0.85,1.12],["pop",3.05,0.85,1.25],["pop",20.32,0.6,0.9],["pop",23.75,0.8,1.2],["pop",24.5,0.8,0.9],["pop",26.03,0.9,1],["stamp",10.47,0.6,1],["count",12.3,0.75,1],["count",20.85,0.7,1.05],["cash",25.2,0.55,1],["field",5.1,9,1],["block",18.37,0.75,1.0],["block",18.58,0.75,1.09],["block",18.79,0.75,1.18],["block",19.0,0.75,1.27],["block",19.21,0.75,1.36]]}

film.py:
"""python3 film.py SITE [t1,t2,...]   with times = stills only, without = out/SITE_p.mp4"""
import sys,json,subprocess,os,base64
from playwright.sync_api import sync_playwright
site=sys.argv[1];stills=[float(x) for x in sys.argv[2].split(',')] if len(sys.argv)>2 else None
FPS=30;VW,VH,OW,OH=390,760,1200,2338;F='f/node_modules/@fontsource/'
ff=lambda fam,p,w:f"@font-face{{font-family:'{fam}';font-weight:{w};src:url(data:font/woff2;base64,{base64.b64encode(open(F+f'{p}/files/{p}-latin-{w}-normal.woff2','rb').read()).decode()})}}"
FONTS=[('Outfit','outfit',(400,500,600,700)),('Baloo 2','baloo-2',(500,600,800)),('Rubik','rubik',(400,500))]
css=''.join(ff(a,b,w) for a,b,W in FONTS for w in W)
CLOCK="""(()=>{let T=0,id=0,q=new Map,tm=new Map;performance.now=()=>T;const D0=1.8e12;Date.now=()=>D0+T;
window.requestAnimationFrame=f=>{q.set(++id,f);return id};window.cancelAnimationFrame=i=>q.delete(i);
window.setTimeout=(f,d=0)=>{tm.set(++id,[T+d,f]);return id};window.clearTimeout=i=>tm.delete(i);
window.__step=ms=>{T+=ms;for(const[i,[t,f]]of[...tm])if(t<=T){tm.delete(i);f()}const r=[...q];q.clear();for(const[,f]of r)f(T)}})()"""
PLAY="""L=>{document.head.insertAdjacentHTML('beforeend','<style>:root{--sb:34px}::-webkit-scrollbar{display:none}</style>');
const cur=document.createElement('div');cur.style.cssText='position:fixed;left:0;top:0;z-index:99999;pointer-events:none;opacity:0';
cur.innerHTML='<div style="width:44px;height:44px;margin:-22px;border-radius:50%;background:#ffffff66;border:2px solid #fff;box-shadow:0 2px 10px #0006"></div>';document.body.append(cur);
document.body.insertAdjacentHTML('beforeend','<div style="position:fixed;z-index:9;left:0;right:0;top:0;height:34px;display:flex;justify-content:space-between;align-items:flex-end;padding:0 24px;font:600 15px Outfit;color:#151a24;pointer-events:none"><span>9:41</span><svg width="58" height="16" fill="#151a24"><path d="M0 9h3v5H0zM5 6h3v8H5zM10 3h3v11h-3z"/><rect x="32" y="3" width="21" height="11" rx="3.4"/><rect x="54.5" y="6.5" width="2" height="4" rx="1"/></svg></div>');
let x=innerWidth*.62,y=innerHeight*.5,press=0;const E=L.map(e=>({...e})),el=s=>document.querySelector(s),ez=k=>k<.5?4*k*k*k:1-(-2*k+2)**3/2;
window.__play=t=>{for(const e of E){if(t<e.t||e.done)continue;const k=Math.min(1,(t-e.t)/(e.d||.001));
if(e.k=='swipe'){if(e.a==null){e.a=scrollY;e.b=el(e.s).getBoundingClientRect().top+scrollY+(e.o||0)*innerHeight}scrollTo(0,e.a+(e.b-e.a)*(1-(1-k)**3.2));const f=Math.min(1,k/.4),h=1-(1-f)**2;x=innerWidth*.8+Math.sin(f*2)*10;y=innerHeight*.74-Math.min(innerHeight*.42,Math.abs(e.b-e.a)*.8)*h*Math.sign(e.b-e.a);cur.style.opacity=k<.4?1:Math.max(0,1-(k-.4)*7)}
if(e.k=='move'){cur.style.opacity=1;if(e.a==null)e.a=[x,y];const b=el(e.s).getBoundingClientRect(),q=ez(k);x=e.a[0]+(b.left+b.width*e.x-e.a[0])*q;y=e.a[1]+(b.top+b.height*e.y-e.a[1])*q}
if(e.k=='click'){cur.style.opacity=1;e.done=1;press=1;el(e.s).click()}
if(k>=1)e.done=1}press*=.86;cur.style.transform=`translate(${x}px,${y}px) scale(${1-press*.28})`}}"""
TL=json.load(open(site+'.json'));os.makedirs('out',exist_ok=True)
with sync_playwright() as p:
    b=p.chromium.launch();c=b.new_context(viewport=dict(width=VW,height=VH),device_scale_factor=OW/VW);g=c.new_page()
    g.on('pageerror',lambda e:print('ERR',e,flush=True))
    g.route('**/fonts.googleapis.com/**',lambda r:r.fulfill(content_type='text/css',body=css))
    g.add_init_script(CLOCK);g.goto(f'http://localhost:8123/{site}/index.html');g.evaluate('document.fonts.ready.then(()=>1)')
    g.evaluate('Promise.all([...document.images].map(i=>i.decode().catch(()=>0))).then(()=>1)');g.evaluate(PLAY,TL['ev'])
    for _ in range(12):g.evaluate('__step(33.333)')
    o=f'out/{site}_p';cd=c.new_cdp_session(g);want={round(s*FPS) for s in stills} if stills else None
    pr=None if stills else subprocess.Popen(['ffmpeg','-y','-loglevel','error','-f','image2pipe','-c:v','mjpeg','-framerate','30','-i','-','-c:v','libx264','-preset','veryfast','-crf','12','-pix_fmt','yuv420p','-vf',f'scale={OW}:{OH}:out_color_matrix=bt709:out_range=tv',o+'.tmp.mp4'],stdin=subprocess.PIPE)
    seen=set()
    for n in range(int(TL['dur']*FPS)):
        g.evaluate('t=>{__play(t);__step(33.3333)}',n/FPS)
        if want is None or n in want:
            j=base64.b64decode(cd.send('Page.captureScreenshot',dict(format='jpeg',quality=93))['data'])
            if want:open(f'{o}_{n/FPS:05.1f}.jpg','wb').write(j)
            else:pr.stdin.write(j)
        for q in g.evaluate('once.filter(o=>o[2]).map(o=>o[0])'):
            if q not in seen:seen.add(q);print('START',q,round(n/FPS,2),flush=True)
        if want and n>=max(want):break
    if pr:pr.stdin.close();assert pr.wait()==0;os.rename(o+'.tmp.mp4',o+'.mp4')
    print('done');b.close()

epi.py:
"""python3 epi.py SITE   out/SITE_p.mp4 + SITE_cap.json + voice.wav + logo.png + snd/ = finished reel"""
import base64,sys,subprocess,json
from playwright.sync_api import sync_playwright
S=sys.argv[1];CF=json.load(open(S+'_cap.json'));C=CF['cap'];D=CF['dur'];INK,A,REST=CF['col'];F='f/node_modules/@fontsource/'
b64=lambda p:base64.b64encode(open(F+p,'rb').read()).decode()
face=lambda fam,p,s,w,r='':f"@font-face{{font-family:'{fam}';font-weight:{w};{r}src:url(data:font/woff2;base64,{b64(f'{p}/files/{p}-{s}-{w}-normal.woff2')})}}"
css=''.join(face('M','mukta-malar',s,w,f'unicode-range:{r};') for w in(500,800) for s,r in(('tamil','U+0B80-0BFF,U+200C-200D'),('latin','U+0000-00FF,U+2000-200B')))
web=''.join(face(n,q,'latin',w) for n,q,W in(('Outfit','outfit',(400,500,600,700)),('Baloo 2','baloo-2',(500,600,800)),('Rubik','rubik',(400,500))) for w in W)
LOGO=base64.b64encode(open('logo.png','rb').read()).decode()
base=f"<style>{css}*{{box-sizing:border-box;margin:0}}body{{font-family:M;color:{INK};background:transparent}}</style>"
with sync_playwright() as p:
    b=p.chromium.launch();g=b.new_page(viewport=dict(width=1080,height=1920),device_scale_factor=2);ok=lambda:g.evaluate('document.fonts.ready.then(()=>1)')
    sp=b.new_page(viewport=dict(width=390,height=760),device_scale_factor=2);sp.route('**/fonts.googleapis.com/**',lambda r:r.fulfill(content_type='text/css',body=web))
    sp.goto(f'http://localhost:8123/{S}/index.html');sp.add_style_tag(content=':root{--sb:26px}');sp.wait_for_timeout(500);im=[]
    for q in CF['side']:
        sp.evaluate('q=>scrollTo(0,document.querySelector(q).getBoundingClientRect().top+scrollY-innerHeight*.12)',q);sp.wait_for_timeout(2600);im.append(base64.b64encode(sp.screenshot(type='jpeg',quality=94)).decode())
    side=lambda x,y,s,i:f'<g transform="translate({x} {y})"><rect x="6" y="40" width="388" height="770" rx="50" fill="#5b6b80" opacity=".34" filter="url(#f)"/><rect width="400" height="780" rx="50" fill="#d5dae2"/><rect x="3" y="3" width="394" height="774" rx="47" fill="#fff"/><svg x="9" y="9" width="382" height="762" viewBox="0 0 390 778"><clipPath id="k{i}"><rect width="390" height="778" rx="42"/></clipPath><g clip-path="url(#k{i})"><image href="data:image/jpeg;base64,{s}" width="390" height="760" y="9"/></g></svg></g>'
    g.set_content(base+f'''<svg width="1080" height="1920" style="position:absolute;inset:0"><defs><mask id="m"><rect width="1080" height="1920" fill="#fff"/><rect x="240" y="410" width="600" height="1169" rx="58" fill="#000"/></mask><linearGradient id="g" x2="0" y2="1"><stop stop-color="#fafbfd"/><stop offset="1" stop-color="#e6e9f0"/></linearGradient><linearGradient id="c" x2="0" y2="1"><stop stop-color="{CF['ring']}"/><stop offset="1" stop-color="#e6ebee"/></linearGradient><filter id="f" x="-30%" y="-20%" width="160%" height="150%"><feGaussianBlur stdDeviation="30"/></filter></defs>
<g mask="url(#m)"><rect width="1080" height="1920" fill="url(#g)"/><circle cx="540" cy="1010" r="500" fill="url(#c)"/><circle cx="92" cy="520" r="30" fill="{A}"/><circle cx="1000" cy="1560" r="22" fill="#e2ac4a"/>{side(-190,640,im[1],1)}{side(870,700,im[0],2)}
<rect x="250" y="470" width="580" height="1150" rx="70" fill="#3d4f66" opacity=".42" filter="url(#f)"/><path d="M835 700h24v120h-24zM221 660h24v70h-24zM221 750h24v110h-24z" fill="#aeb6c2"/><rect x="223" y="393" width="634" height="1203" rx="75" fill="#c9cfd9"/><rect x="229" y="399" width="622" height="1191" rx="69" fill="#fff"/></g></svg><div style="position:absolute;top:1612px;left:0;right:0;text-align:center;font-weight:800;font-size:28px">{CF['handle']}</div><img src="data:image/png;base64,{LOGO}" style="position:absolute;right:44px;top:46px;width:320px">''');ok();g.evaluate('Promise.all([...document.images].map(i=>i.decode()))');g.screenshot(path='out/ep_frame.png',omit_background=True)
    for i,(t,h,s,n) in enumerate(C):
        big=112 if len(h)<9 else 92 if len(h)<18 else 76 if n!=6 else 66
        dots='' if n in(0,6) else '<div style="display:flex;gap:10px;justify-content:center;margin-bottom:14px">'+''.join(f'<i style="width:{84 if k==n else 44}px;height:12px;border-radius:9px;background:{A if k<=n else REST}"></i>' for k in range(1,6))+'</div>'
        num=f'<span style="display:inline-grid;place-items:center;width:88px;height:88px;border-radius:50%;background:{A};color:#fff;font-size:58px;line-height:1;vertical-align:middle;margin-right:22px;padding-top:4px">{n}</span>' if 0<n<6 else ''
        hh=f'<div style="font-weight:800;font-size:{big}px;line-height:1.18;letter-spacing:-.01em;color:{A if n in(0,6) else INK}">{num}<span style="vertical-align:middle">{h}</span></div>';ss=f'<div style="font-weight:500;font-size:42px;line-height:1.35">{s}</div>'
        g.set_content(base+f'<div id=x style="width:1080px;height:290px;display:flex;flex-direction:column;justify-content:center;text-align:center;padding:0 24px">{dots}{ss+hh if i==0 else hh+ss}</div>');ok();g.locator('#x').screenshot(path=f'out/ep_c{i}.png',omit_background=True)
    W=CF['word'];g.set_content(base+f'<div id=x style="width:620px;height:360px;display:grid;place-items:center"><div style="background:{A};color:#fff;border-radius:44px;padding:26px 54px 34px;position:relative"><div style="font-weight:500;font-size:38px">Comment</div><div style="font-weight:800;font-size:{128 if len(W)<6 else 98 if len(W)<7 else 84}px;line-height:.95">{W}</div><svg style="position:absolute;left:70px;bottom:-44px" width="80" height="46"><path d="M0 0H74Q52 36 8 45Q26 22 0 0Z" fill="{A}"/></svg></div></div>');ok();g.locator('#x').screenshot(path='out/ep_st.png',omit_background=True)
    J="const sp=x=>x<=0?0:x>=1?1:1-Math.exp(-6*x)*Math.cos(x*12),cl=x=>Math.min(1,Math.max(0,x));";LAY=[];K=CF.get('stat')
    if CF.get('ask'):
        a0=CF['ask'][0][0]-.05;a1=CF['ask_end'];LAY.append(('q',a0,a1+.25,0,540,1080,760,''.join(f'<div class=q data-t="{t}" data-r="{r}" style="position:absolute;left:{x}px;top:{y}px;background:{"#ffcf3d" if Y else "#fff"};font-weight:800;font-size:50px;line-height:1.2;padding:22px 38px 24px;border-radius:44px;box-shadow:0 18px 40px -8px #0006;white-space:nowrap">{s}</div>' for t,x,y,s,r,Y in CF['ask'])+f"<script>{J}window.f=t=>document.querySelectorAll('.q').forEach(e=>{{const k=sp((t-e.dataset.t)/.6)*(1-cl((t-{a1})/.22));e.style.transform=`rotate(${{+e.dataset.r+Math.sin(t*3+e.offsetTop)*1.2}}deg) scale(${{k}})`;e.style.opacity=k>0?1:0}})</script>"))
    if K:
        ic='<i style="color:'+A+'"><svg viewBox="0 0 24 24" width="54" height="54" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">'+K['icon']+'</svg></i>'
        LAY.append(('d',K['t'],K['t']+3.05,60,680,960,1080,f'<div id=c style="position:absolute;left:130px;top:760px;width:820px;background:#fff;border-radius:56px;padding:38px 46px 34px;box-shadow:0 40px 90px -20px #0009"><div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:20px"><div style="font-weight:800;font-size:44px;line-height:1.2">{K["title"]}</div><div id=n style="font-weight:800;font-size:150px;line-height:.9;color:#cf3a3f">0</div></div><div style="display:grid;grid-template-columns:repeat(10,1fr);gap:9px 0;justify-items:center">{ic*100}</div><div style="font-weight:500;font-size:28px;margin-top:18px;text-align:center">{K["source"]}</div></div><script>{J}const N={K["n"]},T0={K["t"]};'+"const I=[...document.querySelectorAll('i')],o=I.map((_,i)=>i);let r=7;for(let i=99;i>0;i--){r=r*16807%2147483647;const j=r%(i+1);[o[i],o[j]]=[o[j],o[i]]}window.f=t=>{t-=T0+.05;const k=sp(t/.7)*(1-cl((t-2.75)/.2));c.style.transform=`translateY(${(1-k)*160}px) scale(${.7+.3*k})`;c.style.opacity=cl(k*3);let m=0;o.forEach((q,i)=>{const e=I[q];if(i<N){const u=cl((t-.6-i*1.2/N)/.3);if(u>0){m++;e.style.color='#cf3a3f';e.style.transform=`rotate(${u*-14}deg) scale(${1+Math.sin(u*3.14)*.35})`}}else e.style.opacity=1-.65*cl((t-1.7)/.4)});n.textContent=m}</script>"))
    for nm,a,z,x,y,w,h,H in LAY:
        g=b.new_page(viewport=dict(width=1080,height=1920),device_scale_factor=2);g.set_content(base+H);ok()
        for q in range(round((z-a)*30)):g.evaluate('t=>f(t)',a+q/30);g.screenshot(path=f'out/ov_{nm}_{q:03d}.png',omit_background=True,clip=dict(x=x,y=y,width=w,height=h))
    b.close()
# sound: voice, music that dips under it, effects
X=CF['sfx'];ai=['-i',CF['voice'],'-i',CF['music']];M=f"[0]aresample=48000,aformat=channel_layouts=mono,apad=whole_dur={D},asplit[v][sc];[1]aresample=48000,aformat=channel_layouts=stereo,atempo={31.03/(D+.14):.4f},volume=0.27,afade=t=out:st={D-.5}:d=0.5[m];[m][sc]sidechaincompress=threshold=0.03:ratio=3.2:attack=25:release=320[md]"
for i,(n,t,v,pt) in enumerate(X):
    ai+=['-i',f'snd/{n}.mp3'];cut='afade=t=in:d=0.6,afade=t=out:st=3.4:d=1' if n=='field' else 'silenceremove=start_periods=1:start_threshold=-40dB'
    M+=f";[{i+2}]aresample=48000,aformat=channel_layouts=stereo,{cut},asetrate={int(48000*pt)},aresample=48000,volume={v},adelay={int(t*1000)}:all=1[s{i}]"
M+=";[v]aformat=channel_layouts=stereo[vs];[vs][md]"+''.join(f'[s{i}]' for i in range(len(X)))+f"amix=inputs={len(X)+2}:normalize=0,atrim=0:{D},volume=1.5dB,alimiter=limit=0.84:level=false[o]"
subprocess.run(['ffmpeg','-y','-loglevel','error',*ai,'-filter_complex',M,'-map','[o]','out/mix.wav'],check=True)
inp=['-i',f'out/{S}_p.mp4','-i','out/mix.wav']+sum([['-loop','1','-framerate','30','-i',f'out/{n}.png'] for n in['ep_frame','ep_st']+[f'ep_c{i}' for i in range(len(C))]]+[['-framerate','30','-i',f'out/ov_{L[0]}_%03d.png'] for L in LAY],[])
G=f"color=#f1f3f7:s=2160x3840:r=30[b];[b][0]overlay=480:820:format=yuv420[x];[x][2]overlay=0:0[v0]"
for i,(t,*_) in enumerate(C):
    e=C[i+1][0] if i+1<len(C) else D;y=f"200+90*pow(1-min(1,(t-{t})/0.32),3)" if i else "200"
    G+=f";[{i+4}]format=rgba,fade=in:st={t}:d={0.2 if i else 0.01}:alpha=1[c{i}];[v{i}][c{i}]overlay=0:'{y}':enable='between(t,{t},{e-.001})'[v{i+1}]"
v=f'v{len(C)}'
for i,L in enumerate(LAY):G+=f';[{i+4+len(C)}]setpts=PTS+{L[1]}/TB[l{i}];[{v}][l{i}]overlay={L[3]*2}:{L[4]*2}:eof_action=pass[w{i}]';v=f'w{i}'
S0=C[-1][0]+.5;G+=f";[3]format=rgba,rotate='-0.05+0.04*sin(2*PI*t/1.5)':c=none:ow=iw:oh=ih[st];[{v}][st]overlay=x=460:y='1980+900*pow(1-min(1,(t-{S0})/0.5),3)+12*sin(2*PI*t/1.5)':enable='gte(t,{S0})',format=yuv420p[o]"
subprocess.run(['ffmpeg','-y','-loglevel','error',*inp,'-filter_complex',G,'-map','[o]','-map','1:a','-t',str(D),'-c:v','libx264','-preset','veryfast','-crf','17','-maxrate','40M','-bufsize','60M','-c:a','aac','-b:a','192k','-movflags','+faststart','out/'+CF['out']],check=True)

=== 6. HOOK, INSIGHT, CTA ===
- 0 to 4 s: a doubt in voice and caption, while 3 customer questions pop up as bubbles. First frame already complete.
- Point 5 carries the insight most owners do not know, with its source on screen. Say whose data it is.
- Ending: "[WORD]-னு comment பண்ணுங்க", small line "இந்த website-ஐ explore பண்ண link அனுப்புறோம்", swinging "Comment WORD" bubble. One capital English word per industry, never reused.
- The series sends the link by itself (public reply plus DM) once I approve the finished reel. Do not set up an auto reply. If the page is not on the Drawlead website yet, leave the post's link empty; never guess one.

=== 7. MY CORRECTIONS, AS RULES ===
1. No input from me; 4K finishing, strong retention. 2. Same theme, new section animations each time. 3. One industry per reel, what its buyers look for. 4. No kurta, no jeans. 5. 30 seconds or less. 6. Light colours. 7. Show the website, hook ready at the start. 8. Mobile view. 9. Clean app look. 10. Nobody clicks around; they scroll. 11. Cart icon, number on Add to cart, price always shown. 12. Show each aspect differently. 13. My cloned voice only. 14. Always background music and sound effects. 15. More engagement and unusual insights. 16. Drawlead logo top right in every video, @drawlead as the handle. 17. CTA is "explore this website", link sent by automation.

=== 8. DRAWLEAD OS ===
The plan of this reel is already approved in Drawlead OS. ai_agents_series gave you its topic, body (caption), keyword, video_script and the kit link. Do not write a calendar and do not ask for approval. Make every post whose next_step is "make the video", in date order. If I ask to change one reel, change only that and keep the rest.

=== 9. CHECKS AND DELIVERY ===
- No ERR lines, no overlap or cut text, faces whole, right fonts in side phones, logo clear of captions. Numbers agree everywhere.
- ffprobe: 2160x3840, 30 fps, sound, 30 s or less. About -15 LUFS, peak -1.5 dB, voice about 10 dB above music. Look at 12 frames of the finished MP4.
- Make the 1080x1920 upload copy and send it to Drawlead OS with ai_agents_video_upload. Give the page as a zip in the chat and make it a private artifact. Message: table of time, caption, screen; words to listen for (you cannot hear audio); what is sample; credits used and left.
