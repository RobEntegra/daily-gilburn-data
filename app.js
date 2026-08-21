/* Gilburn Park Trial - daily entry app.
   Records both paddocks together so the two are always treated identically.
   Device data (Farmbot water, Optiweigh weights, weather) arrives via the Doovit and is NOT entered here. */

const APPS_SCRIPT_URL = "https://script.google.com/macros/s/AKfycbwQpym6CWHdl0_l5Q--IUKtomBYniKJU6EanG8YSt1QvnvjCaaBbjGlwx_-DU30-6Py/exec";

const $ = id => document.getElementById(id);
const today = new Date().toISOString().slice(0, 10);

const state = {
  clean_pen: "A",
  mob_pen: "A",
  photos: { daily: [], c_before: [], c_after: [], dev: [] }
};
const LIMITS = { daily: 6, c_before: 3, c_after: 3, dev: 4 };

/* ---------- shell ---------- */
["date", "c_date", "d_date", "mob_date"].forEach(id => { if ($(id)) $(id).value = today; });
$("date-sub").textContent = new Date().toLocaleDateString("en-AU",
  { weekday: "long", year: "numeric", month: "long", day: "numeric" });

try {
  const op = localStorage.getItem("gpt_operator");
  if (op) { $("operator").value = op; $("d_by").value = op; $("c_staff").value = op; }
} catch (e) { /* private browsing, no matter */ }

const TABS = ["daily", "clean", "dev", "mob", "recent"];
document.querySelectorAll(".tab").forEach(t => {
  t.addEventListener("click", () => {
    document.querySelectorAll(".tab").forEach(x => x.classList.remove("active"));
    t.classList.add("active");
    TABS.forEach(n => $("tab-" + n).classList.toggle("hide", n !== t.dataset.tab));
    if (t.dataset.tab === "recent") loadRecent();
  });
});

function penToggle(wrapId, key) {
  const wrap = $(wrapId);
  if (!wrap) return;
  wrap.querySelectorAll(".pen-btn").forEach(b => {
    b.addEventListener("click", () => {
      wrap.querySelectorAll(".pen-btn").forEach(x => x.classList.remove("active"));
      b.classList.add("active");
      state[key] = b.dataset.pen;
    });
  });
}
penToggle("clean-pen", "clean_pen");
penToggle("mob-pen", "mob_pen");

window.step = function (id, delta) {
  const el = $(id);
  const v = parseFloat(el.value) || 0;
  const nv = Math.max(0, v + delta);
  el.value = String(id).includes("buckets") ? nv.toFixed(1).replace(/\.0$/, "") : nv;
  if (String(id).startsWith("a_") || String(id).startsWith("b_")) checkParity();
};

function toast(msg, isError) {
  const t = $("toast");
  t.textContent = msg;
  t.classList.toggle("error", !!isError);
  t.classList.add("show");
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove("show"), 4000);
}

function num(id) {
  const v = $(id).value;
  if (v === "" || v === null) return null;
  const n = parseFloat(v);
  return isNaN(n) ? null : n;
}
const txt = id => $(id).value.trim();

/* ---------- photos ---------- */
async function compress(file, maxDim = 1600, quality = 0.82) {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * scale), h = Math.round(bmp.height * scale);
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d").drawImage(bmp, 0, 0, w, h);
  return new Promise(res => c.toBlob(b => {
    const fr = new FileReader();
    fr.onload = () => res({ dataUrl: fr.result, size: b.size });
    fr.readAsDataURL(b);
  }, "image/jpeg", quality));
}

function renderPhotos(key, previewId, hintId, hintText) {
  const wrap = $(previewId);
  wrap.innerHTML = state.photos[key].map((p, i) =>
    `<div class="thumb"><img src="${p.dataUrl}" alt="" />
       <div class="x" data-i="${i}">✕</div>
       <div class="sz">${(p.size / 1024).toFixed(0)}KB</div></div>`).join("");
  wrap.querySelectorAll(".x").forEach(el => el.addEventListener("click", e => {
    state.photos[key].splice(parseInt(e.target.dataset.i, 10), 1);
    renderPhotos(key, previewId, hintId, hintText);
  }));
  $(hintId).textContent = state.photos[key].length
    ? `${state.photos[key].length}/${LIMITS[key]} attached`
    : hintText;
}

function wirePhotos(inputId, key, previewId, hintId, hintText) {
  $(inputId).addEventListener("change", async e => {
    const files = Array.from(e.target.files || []);
    const room = LIMITS[key] - state.photos[key].length;
    if (room <= 0) { toast(`Maximum ${LIMITS[key]} photos here`, true); e.target.value = ""; return; }
    $(hintId).textContent = "Compressing…";
    for (const f of files.slice(0, room)) {
      try { state.photos[key].push(await compress(f)); }
      catch (err) { toast("Image failed: " + err.message, true); }
    }
    renderPhotos(key, previewId, hintId, hintText);
    e.target.value = "";
  });
}
wirePhotos("photo-input", "daily", "photo-preview", "photo-hint", "Compressed before upload. Up to 6 per entry.");
wirePhotos("c-before-input", "c_before", "c-before-preview", "c-before-hint", "Required by the protocol. Up to 3.");
wirePhotos("c-after-input", "c_after", "c-after-preview", "c-after-hint", "Required by the protocol. Up to 3.");
wirePhotos("d-photo-input", "dev", "d-photo-preview", "d-photo-hint", "Optional. Up to 4.");

/* ---------- parity ----------
   Inputs must match: anything done TO the cattle. Blank on one side and filled on the other is a gap.
   Outcomes are free to differ: mortality, sickness, trough condition. Those are what the trial measures. */
const PAIRED_INPUTS = [
  { a: "a_tds",     b: "b_tds",     label: "TDS reading" },
  { a: "a_buckets", b: "b_buckets", label: "Buckets fed" },
  { a: "a_kgb",     b: "b_kgb",     label: "Estimated kg per bucket" },
  { a: "a_bales",   b: "b_bales",   label: "Straw bales" }
];

function parityIssues() {
  const out = [];
  PAIRED_INPUTS.forEach(f => {
    const av = $(f.a).value.trim(), bv = $(f.b).value.trim();
    if (av === "" && bv === "") return;                       // neither taken, fine
    if (av === "" || bv === "") {
      out.push(`${f.label} recorded for ${av === "" ? "B but not A" : "A but not B"}`);
    }
  });
  const ac = $("a_cond").value, bc = $("b_cond").value;
  if ((ac === "") !== (bc === "")) {
    out.push(`Trough condition assessed for ${ac === "" ? "B but not A" : "A but not B"}`);
  }
  return out;
}

/* Feed quantity should be materially the same in both paddocks. A real difference is not a
   missing reading, it is a change to the single controlled variable, so it gets its own warning. */
function feedGap() {
  const fa = (parseFloat($("a_buckets").value) || 0) * (parseFloat($("a_kgb").value) || 0);
  const fb = (parseFloat($("b_buckets").value) || 0) * (parseFloat($("b_kgb").value) || 0);
  if (fa === 0 && fb === 0) return null;
  const diff = Math.abs(fa - fb);
  const pct  = diff / Math.max(fa, fb) * 100;
  if (pct < 2) return null;
  return { fa, fb, diff: Math.round(diff), pct: pct.toFixed(1), more: fa > fb ? "A" : "B" };
}

function checkParity() {
  const box = $("parity");
  const issues = parityIssues();
  const gap = feedGap();
  if (!issues.length && gap) {
    box.innerHTML = `<div class="parity caution"><span>!</span><span><b>Paddock ${gap.more} is being fed more</b>
      A ${Math.round(gap.fa)} kg against B ${Math.round(gap.fb)} kg, a difference of ${gap.diff} kg
      (${gap.pct}%). Feed is meant to be identical in both paddocks. If that is a typo, fix it.
      If the paddocks genuinely got different feed, save this and log a deviation.</span></div>`;
    return true;
  }
  if (!issues.length) {
    box.innerHTML = `<div class="parity ok"><span>✓</span><span><b>Both paddocks match</b>
      Every measurement taken has been recorded for A and B.</span></div>`;
    return true;
  }
  const gapNote = gap ? `<br><br>Feed also differs: A ${Math.round(gap.fa)} kg against B ${Math.round(gap.fb)} kg.` : "";
  box.innerHTML = `<div class="parity bad"><span>!</span><span><b>One paddock is missing a reading</b>
    ${issues.map(i => esc(i)).join("<br>")}<br><br>
    Fill the gap, or if it genuinely applied to one paddock only, log it under Deviation.${gapNote}</span></div>`;
  return false;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

["a_tds","b_tds","a_kgb","b_kgb","a_buckets","b_buckets","a_bales","b_bales","a_cond","b_cond"]
  .forEach(id => { $(id).addEventListener("input", checkParity); $(id).addEventListener("change", checkParity); });
checkParity();

/* ---------- posting ---------- */
async function post(payload) {
  const fd = new FormData();
  fd.append("payload", JSON.stringify(payload));
  const r = await fetch(APPS_SCRIPT_URL, { method: "POST", body: fd });
  return r.json();
}

async function submitWith(btn, label, build, after) {
  const payload = build();
  if (!payload) return;
  btn.disabled = true;
  const original = btn.textContent;
  btn.textContent = "Saving…";
  try {
    const res = await post(payload);
    if (res && res.ok) { toast(label + " saved ✓"); after(); }
    else throw new Error((res && res.error) || "Unknown error from the sheet");
  } catch (e) { toast(e.message, true); }
  finally { btn.disabled = false; btn.textContent = original; }
}

/* ---------- daily ---------- */
$("submit-daily").addEventListener("click", () => {
  submitWith($("submit-daily"), "Daily entry", () => {
    const operator = txt("operator");
    if (!operator) { toast("Enter your name", true); return null; }
    if (!checkParity()) { toast("Both paddocks must match before saving", true); return null; }
    try { localStorage.setItem("gpt_operator", operator); } catch (e) {}

    const feed = (bk, kgb) => (parseFloat($(bk).value) || 0) * (parseFloat($(kgb).value) || 0);
    return {
      type: "daily",
      date: $("date").value,
      operator,
      a_tds_ppm: num("a_tds"),            b_tds_ppm: num("b_tds"),
      a_trough_condition: $("a_cond").value, b_trough_condition: $("b_cond").value,
      a_buckets: num("a_buckets"),        b_buckets: num("b_buckets"),
      a_kg_per_bucket: num("a_kgb"),      b_kg_per_bucket: num("b_kgb"),
      a_feed_kg_est: feed("a_buckets", "a_kgb"), b_feed_kg_est: feed("b_buckets", "b_kgb"),
      a_bales: num("a_bales"),            b_bales: num("b_bales"),
      ration_note: txt("ration_note"),
      a_mortalities: num("a_mort"),       b_mortalities: num("b_mort"),
      a_morbidities: num("a_sick"),       b_morbidities: num("b_sick"),
      a_health_notes: txt("a_health"),    b_health_notes: txt("b_health"),
      notes: txt("notes"),
      photos: state.photos.daily.map(p => p.dataUrl),
      submitted_at: new Date().toISOString()
    };
  }, () => {
    ["a_tds","b_tds","ration_note","a_health","b_health","notes"].forEach(id => $(id).value = "");
    ["a_buckets","b_buckets","a_bales","b_bales","a_mort","b_mort","a_sick","b_sick"].forEach(id => $(id).value = "0");
    $("a_cond").value = ""; $("b_cond").value = "";
    state.photos.daily = [];
    renderPhotos("daily", "photo-preview", "photo-hint", "Compressed before upload. Up to 6 per entry.");
    checkParity();
  });
});

/* ---------- trough clean ---------- */
$("submit-clean").addEventListener("click", () => {
  submitWith($("submit-clean"), "Trough clean", () => {
    if (!$("c_trigger").value) { toast("Select the trigger condition", true); return null; }
    if (!txt("c_staff")) { toast("Enter who did the clean", true); return null; }
    if (!num("c_mins")) { toast("Enter the labour time in minutes", true); return null; }
    if (!$("c_method").value) { toast("Select the method", true); return null; }
    if (!state.photos.c_before.length || !state.photos.c_after.length) {
      toast("Before and after photos are required by the protocol", true); return null;
    }
    return {
      type: "trough_clean",
      date: $("c_date").value,
      paddock: state.clean_pen,
      trigger_condition: $("c_trigger").value,
      labour_minutes: num("c_mins"),
      method: $("c_method").value,
      staff: txt("c_staff"),
      notes: txt("c_notes"),
      photos_before: state.photos.c_before.map(p => p.dataUrl),
      photos_after: state.photos.c_after.map(p => p.dataUrl),
      submitted_at: new Date().toISOString()
    };
  }, () => {
    ["c_mins","c_notes"].forEach(id => $(id).value = "");
    $("c_trigger").value = ""; $("c_method").value = "";
    state.photos.c_before = []; state.photos.c_after = [];
    renderPhotos("c_before", "c-before-preview", "c-before-hint", "Required by the protocol. Up to 3.");
    renderPhotos("c_after", "c-after-preview", "c-after-hint", "Required by the protocol. Up to 3.");
  });
});

/* ---------- deviation ---------- */
$("submit-dev").addEventListener("click", () => {
  submitWith($("submit-dev"), "Deviation", () => {
    if (!$("d_type").value) { toast("Select the deviation type", true); return null; }
    if (!$("d_pad").value) { toast("Select which paddock was affected", true); return null; }
    if (!txt("d_by")) { toast("Enter who is reporting this", true); return null; }
    if (txt("d_desc").length < 15) { toast("Describe what happened, briefly is fine", true); return null; }
    return {
      type: "deviation",
      date: $("d_date").value,
      deviation_type: $("d_type").value,
      paddock_affected: $("d_pad").value,
      downtime_hours: num("d_down"),
      resolved: $("d_res").value,
      description: txt("d_desc"),
      reported_by: txt("d_by"),
      photos: state.photos.dev.map(p => p.dataUrl),
      submitted_at: new Date().toISOString()
    };
  }, () => {
    ["d_down","d_desc"].forEach(id => $(id).value = "");
    $("d_type").value = ""; $("d_pad").value = ""; $("d_res").value = "No";
    state.photos.dev = [];
    renderPhotos("dev", "d-photo-preview", "d-photo-hint", "Optional. Up to 4.");
  });
});

/* ---------- mob ---------- */
$("submit-mob").addEventListener("click", () => {
  submitWith($("submit-mob"), "Mob", () => {
    if (!num("mob_head")) { toast("Head count required", true); return null; }
    return {
      type: "mob",
      date: $("mob_date").value,
      paddock: state.mob_pen,
      head_count: num("mob_head"),
      avg_induction_weight_kg: num("mob_weight"),
      origin: txt("mob_origin"),
      notes: txt("mob_notes"),
      submitted_at: new Date().toISOString()
    };
  }, () => {
    ["mob_head","mob_weight","mob_origin","mob_notes"].forEach(id => $(id).value = "");
  });
});

/* ---------- recent ---------- */
async function loadRecent() {
  const list = $("recent-list");
  list.innerHTML = '<div class="empty">Loading…</div>';
  try {
    const r = await fetch(APPS_SCRIPT_URL + "?action=recent");
    const data = await r.json();
    if (!data.entries || !data.entries.length) {
      list.innerHTML = '<div class="empty">No entries yet</div>'; return;
    }
    list.innerHTML = data.entries.map(e => {
      let pill = '<span class="pill both">Both</span>', body = "";
      if (e.type === "daily") {
        body = `Feed A ${e.a_feed_kg_est ?? "–"} kg / B ${e.b_feed_kg_est ?? "–"} kg` +
               ` · TDS A ${e.a_tds_ppm ?? "–"} / B ${e.b_tds_ppm ?? "–"} ppm` +
               ` · Mort A ${e.a_mortalities ?? 0} / B ${e.b_mortalities ?? 0}`;
      } else if (e.type === "trough_clean") {
        pill = `<span class="pill ${e.paddock === "B" ? "trial" : "control"}">Trough ${esc(e.paddock || "")}</span>`;
        body = `Cleaned — ${esc(e.trigger_condition || "")} · ${e.labour_minutes ?? "–"} min · ${esc(e.method || "")}`;
      } else if (e.type === "deviation") {
        pill = '<span class="pill dev">Deviation</span>';
        body = `${esc(e.deviation_type || "")} · Paddock ${esc(e.paddock_affected || "")}` +
               (e.downtime_hours ? ` · ${e.downtime_hours} h downtime` : "") +
               ` · ${e.resolved === "Yes" ? "resolved" : "ongoing"}`;
      } else if (e.type === "mob") {
        pill = `<span class="pill ${e.paddock === "B" ? "trial" : "control"}">Paddock ${esc(e.paddock || "")}</span>`;
        body = `Mob inducted — ${e.head_count} head at ${e.avg_induction_weight_kg ?? "?"} kg from ${esc(e.origin || "?")}`;
      }
      const extra = e.description || e.notes;
      return `<div class="entry"><div class="head"><strong>${esc(e.date || "")}</strong>${pill}</div>
        <div>${body}</div>
        ${extra ? `<div style="color:var(--muted);margin-top:5px">${esc(extra)}</div>` : ""}</div>`;
    }).join("");
  } catch (e) {
    list.innerHTML = `<div class="empty">Could not load: ${esc(e.message)}</div>`;
  }
}
