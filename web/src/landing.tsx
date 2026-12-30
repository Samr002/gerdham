import { useEffect, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { useI18n } from "./i18n";

export const GITHUB = "https://github.com/Samr002/gerdham";
type Dl = { version: string; file: string; size: number; android?: { version: string; file: string; size: number } };

export function useDownloads() {
  const [d, setD] = useState<Dl | null>(null);
  useEffect(() => { fetch("/download/version.json", { cache: "no-store" }).then((r) => (r.ok ? r.json() : null)).then((j) => j?.file && setD(j)).catch(() => {}); }, []);
  return d;
}

const L = {
  en: {
    eyebrow: "Self-hosted · Open source", h1a: "Meetings you", h1b: "host yourself",
    sub: "Video calls for up to 20 people on your own server. Draw on a shared screen together, record, and get meeting notes in Persian. Nothing leaves your server.",
    req: "Request access", dl: "Download", github: "View on GitHub",
    chips: ["Up to 20 people", "Persian and English", "AGPL-3.0 open source"],
    featT: "Everything a meeting needs", featS: "Built for small teams, classes and families who want a private room that just works.",
    feats: [
      ["Clear calls", "HD video, noise removal, background blur, speaker and gallery view. Works on weak networks, even when UDP is blocked."],
      ["Draw together", "Everyone can write and draw on a shared screen when the host allows it. See who drew, and revoke with one click."],
      ["Record and notes", "Record in the browser, share a link that expires. Turn speech into text notes for Persian meetings."],
      ["Private by design", "Waiting room, lock, passcode, invites only. No guests, no third-party scripts, your data stays on your server."],
      ["Every device", "Windows app with a drawing overlay on your desktop, Android app, and any modern browser including iPhone."],
      ["Persian first", "Full right-to-left interface in Persian, also English. Telegram approvals for new members are optional."],
    ],
    prevT: "See it in action", prevS: "A shared screen, everyone drawing, everyone heard.",
    dlT: "Get Gerdham", dlS: "Pick your device. The app opens your server, so the interface always stays up to date.",
    win: "Windows", winS: "Desktop app with drawing overlay", and: "Android", andS: "One APK for phones and tablets", web: "Browser", webS: "Chrome, Edge, Safari, Firefox: no install",
    direct: "Direct download", fromGh: "GitHub", openWeb: "Open in browser", soon: "Coming soon", mb: "MB", need: "Android 7 or newer",
    ctaT: "Ready for your first meeting?", ctaS: "Sign in, create a meeting and send the link.",
    login: "Sign in", rights: "Open source under AGPL-3.0", feat: "Features", how: "Download",
  },
  fa: {
    eyebrow: "خودمیزبان · متن‌باز", h1a: "جلسه‌هایی که", h1b: "خودتان میزبانی می‌کنید",
    sub: "تماس تصویری برای تا ۲۰ نفر روی سرور خودتان. با هم روی صفحهٔ اشتراکی بکشید، ضبط کنید و یادداشت جلسه به فارسی بگیرید. هیچ چیز از سرور شما بیرون نمی‌رود.",
    req: "درخواست دسترسی", dl: "دانلود", github: "مشاهده در GitHub",
    chips: ["تا ۲۰ نفر", "فارسی و انگلیسی", "متن‌باز AGPL-3.0"],
    featT: "هر چه یک جلسه لازم دارد", featS: "برای تیم‌های کوچک، کلاس‌ها و خانواده‌هایی که اتاق خصوصی و بی‌دردسر می‌خواهند.",
    feats: [
      ["تماس شفاف", "تصویر HD، حذف نویز، محو پس‌زمینه، نمای گوینده و گالری. روی شبکهٔ ضعیف و حتی وقتی UDP بسته است کار می‌کند."],
      ["نقاشی گروهی", "اگر میزبان اجازه دهد همه روی صفحهٔ اشتراکی می‌نویسند و می‌کشند. معلوم است چه کسی کشیده و با یک کلیک دسترسی بسته می‌شود."],
      ["ضبط و یادداشت", "ضبط در مرورگر و لینک دانلود منقضی‌شونده. تبدیل گفتار به متن برای جلسه‌های فارسی."],
      ["خصوصی از پایه", "اتاق انتظار، قفل، رمز جلسه، فقط با دعوت. بدون مهمان و اسکریپت بیرونی؛ داده‌ها روی سرور شما می‌ماند."],
      ["روی هر دستگاه", "برنامهٔ ویندوز با لایهٔ نقاشی روی دسکتاپ، برنامهٔ اندروید و هر مرورگر امروزی از جمله آیفون."],
      ["فارسی در اولویت", "رابط کامل راست‌به‌چپ به فارسی و همچنین انگلیسی. تأیید اعضای جدید با تلگرام اختیاری است."],
    ],
    prevT: "ببینید چطور کار می‌کند", prevS: "یک صفحهٔ اشتراکی، همه در حال کشیدن، صدای همه شنیده می‌شود.",
    dlT: "گردهم را بگیرید", dlS: "دستگاه خود را انتخاب کنید. برنامه سرور شما را باز می‌کند و رابط همیشه به‌روز است.",
    win: "ویندوز", winS: "برنامهٔ دسکتاپ با لایهٔ نقاشی", and: "اندروید", andS: "یک APK برای گوشی و تبلت", web: "مرورگر", webS: "Chrome، Edge، Safari، Firefox: بدون نصب",
    direct: "دانلود مستقیم", fromGh: "GitHub", openWeb: "باز کردن در مرورگر", soon: "به‌زودی", mb: "مگابایت", need: "اندروید ۷ یا بالاتر",
    ctaT: "برای اولین جلسه آماده‌اید؟", ctaS: "وارد شوید، جلسه بسازید و لینک را بفرستید.",
    login: "ورود", rights: "متن‌باز تحت AGPL-3.0", feat: "ویژگی‌ها", how: "دانلود",
  },
} as const;

const ico = (d: ReactNode) => <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{d}</svg>;
const FICONS = [
  ico(<><rect x="3" y="6" width="13" height="12" rx="3" /><path d="m16 10 5-3v10l-5-3" /></>),
  ico(<><path d="M4 20c4-1 5-6 8-9 2-2 5-1 6-3" /><path d="m16 4 4 4-9 9H7v-4z" /></>),
  ico(<><circle cx="12" cy="12" r="9" /><circle cx="12" cy="12" r="3.5" fill="currentColor" /></>),
  ico(<><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 0 1 8 0v3" /></>),
  ico(<><rect x="3" y="4" width="18" height="12" rx="2" /><path d="M8 20h8M12 16v4" /></>),
  ico(<><path d="M4 6h16M4 12h10M4 18h16" /><path d="m17 11 3 1-3 1" /></>),
];
const GH = <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" /></svg>;
const WIN = ico(<><path d="M3 5.5 11 4v7H3zM13 3.7 21 2.500V11h-8zM3 13h8v7l-8-1.500zM13 13h8v8.500L13 20z" /></>);
const AND = ico(<><path d="M6 10h12v8a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2zM7 7a5 5 0 0 1 10 0M9 3.500 10 5.500M15 3.500 14 5.500" /><circle cx="10" cy="7.500" r=".6" fill="currentColor" /><circle cx="14" cy="7.500" r=".6" fill="currentColor" /></>);
const WEB = ico(<><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18" /></>);

/** Adds `.in` to every `.rv` element when it scrolls into view (CSS does the animation). */
function useReveal(root: React.RefObject<HTMLElement | null>) {
  useEffect(() => {
    const els = Array.from(root.current?.querySelectorAll(".rv") ?? []);
    if (!("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
    const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } }), { threshold: 0.12 });
    els.forEach((e) => io.observe(e)); return () => io.disconnect();
  }, [root]);
}

export function DownloadCards({ compact = false }: { compact?: boolean }) {
  const { lang } = useI18n(); const T = L[lang === "fa" ? "fa" : "en"]; const d = useDownloads();
  const gh = (f: string) => `${GITHUB}/releases/download/v${d?.version}/${f}`;
  return (
    <div className={`dlgrid${compact ? " compact" : ""}`}>
      <div className="dlc rv"><div className="dli">{WIN}</div><h3>{T.win}</h3><p>{T.winS}{d ? ` · v${d.version}` : ""}</p>
        {d ? <div className="dlb"><a className="btn" href={`/download/${d.file}`} download>{T.direct} · {Math.round(d.size / 1048576)} {T.mb}</a><a className="btn ghost" href={gh(d.file)} target="_blank" rel="noreferrer">{T.fromGh}</a></div> : <div className="dlb"><a className="btn ghost" href={`${GITHUB}/releases/latest`} target="_blank" rel="noreferrer">{T.fromGh}</a></div>}</div>
      <div className="dlc rv"><div className="dli">{AND}</div><h3>{T.and}</h3><p>{T.andS} · {T.need}</p>
        {d?.android ? <div className="dlb"><a className="btn" href={`/download/${d.android.file}`} download>{T.direct} · {d.android.size < 1048576 ? `${Math.round(d.android.size / 1024)} KB` : `${(d.android.size / 1048576).toFixed(1)} ${T.mb}`}</a><a className="btn ghost" href={gh(d.android.file)} target="_blank" rel="noreferrer">{T.fromGh}</a></div> : <div className="dlb"><span className="soon">{T.soon}</span></div>}</div>
      <div className="dlc rv"><div className="dli">{WEB}</div><h3>{T.web}</h3><p>{T.webS}</p>
        <div className="dlb"><Link className="btn" to="/login">{T.openWeb}</Link></div></div>
    </div>
  );
}

function Mock() {
  const names = ["Sara", "Reza", "Mina", "Arman", "Nika", "Bahar"];
  return (
    <div className="mock rv" aria-hidden="true">
      <div className="mbar"><i /><i /><i /><span>gerdham.example/m/weekly-sync</span><b className="rec">REC</b></div>
      <div className="mbody">
        <div className="mscreen">
          <div className="mdoc"><s style={{ width: "38%" }} /><s style={{ width: "70%" }} /><s style={{ width: "55%" }} /><s style={{ width: "62%" }} /><div className="mblock" /></div>
          <svg className="mpen" viewBox="0 0 400 220" preserveAspectRatio="none"><path className="p1" d="M40 150 C 90 90, 140 190, 200 120 S 300 70, 360 110" /><path className="p2" d="M60 60 C 110 30, 170 40, 230 55" /><circle className="p3" cx="300" cy="170" r="26" /></svg>
          <span className="mtag t1">Sara</span><span className="mtag t2">Reza</span>
        </div>
        <div className="mstrip">{names.map((n, i) => <div key={n} className={`mt m${i}${i === 1 ? " sp" : ""}`}><span>{n[0]}</span></div>)}</div>
      </div>
    </div>
  );
}

export function Landing({ login }: { login: ReactNode }) {
  const { lang } = useI18n(); const T = L[lang === "fa" ? "fa" : "en"]; const root = useRef<HTMLDivElement>(null); useReveal(root);
  return (
    <div className="landing" ref={root}>
      <div className="aurora" aria-hidden="true"><i /><i /><i /></div>
      <section className="hero">
        <div className="herotxt">
          <span className="eyebrow">{T.eyebrow}</span>
          <h1>{T.h1a} <em>{T.h1b}</em></h1>
          <p className="lead">{T.sub}</p>
          <div className="herocta">
            <Link className="btn big" to="/request">{T.req}</Link>
            <a className="btn big ghost" href="#download">{T.dl}</a>
            <a className="btn big ghost gh" href={GITHUB} target="_blank" rel="noreferrer">{GH}{T.github}</a>
          </div>
          <ul className="chips">{T.chips.map((c) => <li key={c}>{c}</li>)}</ul>
        </div>
        <div className="herologin">{login}</div>
      </section>

      <section className="sect"><Mock /></section>

      <section className="sect" id="features">
        <div className="sh rv"><h2>{T.featT}</h2><p>{T.featS}</p></div>
        <div className="fgrid">
          {T.feats.map(([h, p], i) => <div className="fc rv" key={h} style={{ transitionDelay: `${(i % 3) * 70}ms` }}><div className="fi">{FICONS[i]}</div><h3>{h}</h3><p>{p}</p></div>)}
        </div>
      </section>

      <section className="sect" id="download">
        <div className="sh rv"><h2>{T.dlT}</h2><p>{T.dlS}</p></div>
        <DownloadCards />
      </section>

      <section className="sect cta rv">
        <h2>{T.ctaT}</h2><p>{T.ctaS}</p>
        <div className="herocta"><a className="btn big" href="#top" onClick={(e) => { e.preventDefault(); window.scrollTo({ top: 0, behavior: "smooth" }); }}>{T.login}</a>
          <a className="btn big ghost gh" href={GITHUB} target="_blank" rel="noreferrer">{GH}GitHub</a></div>
      </section>
      <footer className="foot"><span>Gerdham · {T.rights}</span><a href={GITHUB} target="_blank" rel="noreferrer">{GH}Samr002/gerdham</a></footer>
    </div>
  );
}
