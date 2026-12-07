import React, { useState, useEffect } from "react";
import { initializeApp } from "firebase/app";
import { getDatabase, ref, set, onValue, remove, get } from "firebase/database";
import { getAuth, signInAnonymously, onAuthStateChanged, createUserWithEmailAndPassword, signInWithEmailAndPassword, sendPasswordResetEmail, EmailAuthProvider, linkWithCredential, fetchSignInMethodsForEmail } from "firebase/auth";

const firebaseConfig = {
  apiKey: "AIzaSyAsWuJRelERz7W2QG3-DPaOprKKT0TJBA4",
  authDomain: "h19golf-4624f.firebaseapp.com",
  databaseURL: "https://h19golf-4624f-default-rtdb.firebaseio.com",
  projectId: "h19golf-4624f",
  storageBucket: "h19golf-4624f.firebasestorage.app",
  messagingSenderId: "476582553669",
  appId: "1:476582553669:web:b01cbb904a8a9a4f1e1b2c"
};
const firebaseApp = initializeApp(firebaseConfig);
const db = getDatabase(firebaseApp);
const auth = getAuth(firebaseApp);

// ── Firebase Auth anónimo ─────────────────────────────────────────────────────
// Genera un uid permanente por dispositivo. Se usa para sesiones en Fase 2+.
// No cambia ningún comportamiento actual — solo garantiza que el usuario tiene
// un uid de Firebase antes de cualquier operación con la base de datos.
signInAnonymously(auth).catch(() => {});  // silencioso — app funciona sin auth

// ── Utilidades de auth ───────────────────────────────────────────────────────
// sha256 usando Web Crypto API nativa (disponible en todos los browsers modernos)
async function sha256(str) {
  const msgBuf = new TextEncoder().encode(str);
  const hashBuf = await crypto.subtle.digest("SHA-256", msgBuf);
  return Array.from(new Uint8Array(hashBuf)).map(b => b.toString(16).padStart(2,"0")).join("");
}

// Hash del NIP con salt = clubId + playerId (evita rainbow table cross-club)
async function hashNIP(nip, clubId, playerId) {
  return sha256(String(nip) + String(clubId) + String(playerId));
}

// ID del club original — todos los datos existentes pertenecen a este club
const CLUB_H19_ID = "club_h19";

// ── Helpers de ruta (Fase 3) ─────────────────────────────────────────────────
// Todas las rutas de datos apuntan a clubes/{clubId}/ para la arquitectura
// multi-club. Las funciones de escritura hacen dual-write (club + raíz) durante
// la transición para mantener compatibilidad con clientes viejos.
const clubPath   = (path) => `clubes/${CLUB_H19_ID}/${path}`;
const clubRef    = (path) => ref(db, clubPath(path));

// ── Formato de ID de jugador ─────────────────────────────────────────────────
// Convierte número entero → "H19-000001". Acepta también strings ya formateados.
function fmtPlayerId(id) {
  if (id === null || id === undefined) return "—";
  const n = typeof id === "string" && id.startsWith("H19-")
    ? parseInt(id.replace("H19-", ""), 10)
    : parseInt(id, 10);
  if (isNaN(n)) return String(id);
  return "H19-" + String(n).padStart(6, "0");
}
// Extrae el número entero de un ID (sea numérico o "H19-000003" → 3)
function parsePlayerId(id) {
  if (typeof id === "number") return id;
  if (typeof id === "string" && id.startsWith("H19-"))
    return parseInt(id.replace("H19-", ""), 10);
  return parseInt(id, 10);
}

// Inicializar el nodo del club H19 y migrar datos de raíz si es necesario.
async function initClubH19() {
  try {
    const metaRef = ref(db, `clubes/${CLUB_H19_ID}`);
    const snap = await get(metaRef);
    const version = snap.exists() ? (snap.val().version || 1) : 0;

    // Crear metadata del club si no existe
    if (!snap.exists()) {
      await set(metaRef, {
        nombre: "Club de Golf H19 — Chacales Team",
        createdAt: Date.now(),
        activo: true,
        config: { hoyos: 18, moneda: "USD" },
        admins: {},
        version: 1,  // se actualizará a 3 tras migración
      });
    }

    // Migración Fase 3: copiar nodos raíz → clubes/club_h19/ si aún no migrados
    if (version < 3) {
      const nodosARaiz = ["directorio", "historial", "historialTorneos", "torneos"];
      for (const nodo of nodosARaiz) {
        try {
          const rootSnap = await get(ref(db, nodo));
          if (!rootSnap.exists()) continue;
          const clubSnap = await get(clubRef(nodo));
          if (!clubSnap.exists()) {
            await set(clubRef(nodo), rootSnap.val());
          }
        } catch(e) { /* continuar con el siguiente nodo */ }
      }
      // Marcar migración completa
      await set(ref(db, `clubes/${CLUB_H19_ID}/version`), 3);
    }
  } catch(e) { /* silencioso — no interrumpe la app */ }
}

const DEFAULT_APUESTA = 50;
const DEFAULT_MARCA_VAL = 10;
const DEFAULT_TARJETA_VAL = 10;
const ADMIN_PIN = "1919";

// Campos personalizados guardados en localStorage
const getCamposCustom = () => { try { return JSON.parse(localStorage.getItem("h19-campos-custom")||"{}"); } catch(e) { return {}; } };
const saveCamposCustom = (c) => { try { localStorage.setItem("h19-campos-custom", JSON.stringify(c)); } catch(e) {} };

const CAMPOS = {
  huerta:    { nombre: "Club de Golf La Huerta",   pares: [4,3,3,3,3,4,3,3,3,4,3,3,3,3,4,3,3,3],
    greens: [
      {lat:19.0601039, lng:-98.3301499}, {lat:19.0598427, lng:-98.3300061}, {lat:19.058892, lng:-98.3300967},
      {lat:19.058652, lng:-98.3307404}, {lat:19.0596076, lng:-98.3300105}, {lat:19.0585069, lng:-98.3313680},
      {lat:19.059541, lng:-98.3316322}, {lat:19.0597324, lng:-98.3309748}, {lat:19.0588899, lng:-98.3317317},
    ],
    waypoints: {
      5: { label:"La Vista", lat:19.0583248, lng:-98.33006978 },
    } },
  lavista:   { nombre: "La Vista Country Club",              pares: [4,3,4,5,4,4,3,4,5,5,4,3,4,4,5,4,3,4] },
  campestre: { nombre: "Club Campestre de Puebla",           pares: [4,3,5,4,4,4,4,3,5,4,4,5,3,4,5,4,3,4] },
  soltepec:  { nombre: "Club de Golf Hacienda Soltepec",     pares: [4,4,5,3,5,3,4,4,3,4,4,5,3,5,3,4,4,3] },
  elcristo:  { nombre: "El Cristo Golf & Country Club",      pares: [5,3,4,4,4,4,3,4,5,5,3,4,4,4,5,4,3,4] },
  cuernavaca:{ nombre: "Club de Golf de Cuernavaca",         pares: [4,4,5,4,3,4,3,4,4,4,4,5,4,3,4,3,4,4] },
  xalapa:    { nombre: "Club de Golf Xalapa",                pares: [4,4,5,4,5,3,4,4,3,4,3,4,5,3,4,5,3,4] },
  cordobes:  { nombre: "Club Campestre Cordobés",            pares: [4,3,5,4,3,5,4,4,4,4,3,5,5,3,4,4,4,4] },
  otro:      { nombre: "Otro campo",                         pares: null },
};

// Distancia en yardas entre 2 coordenadas GPS (fórmula de Haversine)
// HC efectivo según número de hoyos (9 hoyos = HC/2 redondeado arriba)
const hcEf = (hc, nHoles) => { const h = hc ?? 0; return nHoles <= 9 ? Math.ceil(h / 2) : h; };

function distanciaYardas(lat1, lng1, lat2, lng2) {
  const R = 6371000; // radio de la Tierra en metros
  const toRad = (d) => d * Math.PI / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat/2)**2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng/2)**2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  const metros = R * c;
  return Math.round(metros * 1.09361); // metros a yardas
}

// Obtiene el waypoint (punto intermedio/dogleg) para un hoyo dado, si existe
function getWaypoint(campo, holeIndex) {
  const c = CAMPOS[campo];
  if (!c || !c.waypoints) return null;
  const idx = holeIndex % 9;
  return c.waypoints[idx] || null;
}

// Obtiene la coordenada del green para un hoyo dado, considerando que en 18 hoyos se repite el recorrido de 9
function getGreenCoord(campo, holeIndex) {
  const c = CAMPOS[campo];
  if (!c || !c.greens) return null;
  const idx = holeIndex % c.greens.length;
  return c.greens[idx] || null;
}

const MARCAS_MULTI = [
  { key: "holeinone", label: "🎯 Hole in One", pts: 10 },
  { key: "eagle",     label: "🦅 Eagle",       pts: 6  },
  { key: "birdie",    label: "🐦 Birdie",      pts: 2  },
  { key: "holeout",   label: "🕳️ Hole out",   pts: 1  },
  { key: "sandy",     label: "🏖️ Sandy par",  pts: 2  },
];

const TARJETAS = [
  { key: "ob",        label: "🚫 Out of Bound", auto: false },
  { key: "water",     label: "💧 Water",         auto: false },
  { key: "sand",      label: "⛱️ Sand",          auto: false },
  { key: "sapo",      label: "🌊 Aquaman",        auto: false }, // 2+ waters consecutivos mismo hoyo → paga al grupo
  { key: "arbol",     label: "🌳 Árbol",         auto: false },
  { key: "threeput",  label: "🐍 Culebra",       auto: false }, // antes "Three putt"
  { key: "anaconda",  label: "🐊 Anaconda",      auto: false }, // 4+ putts en un hoyo → paga a todo el torneo
  { key: "doblepar",  label: "🔻 MP del Hoyo",   auto: true  },
  { key: "peorscore", label: "🪣 MP General",     auto: true  },
];

const D = {
  bg: "#F5F0E8", surface: "#FFFFFF", card: "#FFFFFF", border: "#DDD5C0",
  gold: "#9A6F00", goldLight: "#C49A00", goldDim: "#FDF3D0",
  text: "#1A1A1A", textSub: "#6B6150", textDim: "#B0A690",
  green: "#1B5E20", greenBg: "#E8F5E9", red: "#B71C1C", redBg: "#FFEBEE",
  success: "#2E7D32", danger: "#C62828",
};

const COLORS = [
  {bg:"#D6E4F7",fg:"#1A4A8A"},{bg:"#D4EDD8",fg:"#1A5C24"},
  {bg:"#F7E6D4",fg:"#8A3A0A"},{bg:"#F7D4E6",fg:"#8A0A40"},
  {bg:"#E4D4F7",fg:"#4A1A8A"},{bg:"#F7D4F0",fg:"#8A1A7A"},
  {bg:"#D4F0E8",fg:"#0A5A3A"},{bg:"#F7EDD4",fg:"#7A5000"},
  {bg:"#D4D8F7",fg:"#1A1A8A"},{bg:"#F7D8D4",fg:"#8A1A14"},
];

const col = (id) => {
  let n = typeof id === "number" ? id : String(id).split("").reduce((a,c) => a + c.charCodeAt(0), 0);
  return COLORS[Math.abs(n) % COLORS.length];
};
const fmt = (n) => n >= 0 ? `+$${n}` : `-$${Math.abs(n)}`;
const fmtC = (n) => n >= 0 ? D.success : D.danger;

const emptyMarca = (n) => ({
  multi: Array(n).fill(null).map(() => ({ holeinone:false, eagle:false, birdie:false, holeout:false, sandy:false })),
  oyes: null, regulation: null,
});
const emptyTarjetas = () => { const t = {}; TARJETAS.forEach(tj => { t[tj.key] = null; }); t["threeput_hole"] = null; t["anaconda_hole"] = null; t["doblepar_hole"] = null; return t; };

// Firebase convierte arrays a objetos — normalizar al leer
// Helper: Firebase puede devolver arrays como objetos {0:x,1:y} — siempre convertir
const toArr = (x) => {
  if (!x) return [];
  if (Array.isArray(x)) return x;
  if (typeof x === 'object') return Object.values(x);
  return [];
};

const normalizeTarjetas = (t) => {
  if (!t) return emptyTarjetas();
  const result = { ...emptyTarjetas(), ...t };
  // peorscore puede ser un array serializado como objeto {0:0, 1:1}
  if (result.peorscore !== null && result.peorscore !== undefined && !Array.isArray(result.peorscore) && typeof result.peorscore === 'object') {
    result.peorscore = Object.values(result.peorscore);
  }
  // anaconda puede ser array (empate) serializado como objeto desde Firebase
  if (result.anaconda !== null && result.anaconda !== undefined && !Array.isArray(result.anaconda) && typeof result.anaconda === 'object') {
    result.anaconda = Object.values(result.anaconda);
  }
  return result;
};

function Avatar({ name, id, size = 32 }) {
  const c = col(id);
  const nameStr = String(name || '?');
  return (
    <div style={{ width:size, height:size, borderRadius:"50%", background:c.bg, color:c.fg, display:"flex", alignItems:"center", justifyContent:"center", fontSize:size*0.34, fontWeight:700, flexShrink:0, border:`1px solid ${c.fg}33` }}>
      {nameStr.substring(0,2).toUpperCase()}
    </div>
  );
}

// ─── SELECTOR DE CAMPO ────────────────────────────────
function CampoSelector({ campo, setCampo, nHoles, setNHoles }) {
  const [camposCustom, setCamposCustom] = useState(getCamposCustom);
  const [addingCampo, setAddingCampo] = useState(false);
  const [newNombre, setNewNombre] = useState("");
  const [newPares, setNewPares] = useState(Array(18).fill(4));
  const [newHoles, setNewHoles] = useState(18);

  const todosLosCampos = { ...CAMPOS };
  Object.entries(camposCustom).forEach(([k,v]) => { todosLosCampos[k] = v; });

  const guardarCampo = () => {
    if (!newNombre.trim()) return;
    const key = "custom_" + newNombre.trim().toLowerCase().replace(/\s+/g,"_").replace(/[^a-z0-9_]/g,"");
    const pares = newPares.slice(0, newHoles);
    const nuevo = { ...camposCustom, [key]: { nombre: newNombre.trim(), pares, custom: true } };
    saveCamposCustom(nuevo);
    setCamposCustom(nuevo);
    setCampo(key);
    if (setNHoles) setNHoles(newHoles);
    setAddingCampo(false);
    setNewNombre("");
    setNewPares(Array(18).fill(4));
  };

  const eliminarCampo = (key, e) => {
    e.stopPropagation();
    const nuevo = { ...camposCustom };
    delete nuevo[key];
    saveCamposCustom(nuevo);
    setCamposCustom(nuevo);
    if (campo === key) setCampo("otro");
  };

  if (addingCampo) {
    const parTotal = newPares.slice(0, newHoles).reduce((a,b)=>a+b,0);
    return (
      <div>
        <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:12 }}>
          <button onClick={() => setAddingCampo(false)} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Volver</button>
          <div style={{ fontSize:14, fontWeight:700, color:D.gold }}>Nuevo campo</div>
        </div>
        <input value={newNombre} onChange={e=>setNewNombre(e.target.value)} placeholder="Nombre del club"
          style={{ width:"100%", padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14, marginBottom:12, boxSizing:"border-box" }} />
        <div style={{ display:"flex", gap:8, marginBottom:12 }}>
          {[9,18].map(h => (
            <button key={h} onClick={() => setNewHoles(h)} style={{ flex:1, padding:9, border:`1px solid ${newHoles===h?D.gold:D.border}`, borderRadius:10, background:newHoles===h?D.goldDim:"transparent", color:newHoles===h?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>
              {h} hoyos
            </button>
          ))}
        </div>
        <div style={{ marginBottom:8, fontSize:12, color:D.textSub }}>Par por hoyo: <span style={{ color:D.gold, fontWeight:700 }}>Total: {parTotal}</span></div>
        <div style={{ display:"grid", gridTemplateColumns:"repeat(9, 1fr)", gap:4, marginBottom:16 }}>
          {Array(newHoles).fill(0).map((_, h) => (
            <div key={h} style={{ textAlign:"center" }}>
              <div style={{ fontSize:10, color:D.textDim, marginBottom:2 }}>{h+1}</div>
              <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:2 }}>
                <button onClick={() => setNewPares(p => p.map((v,i)=>i===h?Math.min(6,v+1):v))}
                  style={{ width:28, height:20, border:`1px solid ${D.border}`, borderRadius:4, background:D.surface, color:D.gold, fontSize:12, cursor:"pointer", padding:0 }}>+</button>
                <div style={{ fontSize:14, fontWeight:700, color:D.text }}>{newPares[h]}</div>
                <button onClick={() => setNewPares(p => p.map((v,i)=>i===h?Math.max(3,v-1):v))}
                  style={{ width:28, height:20, border:`1px solid ${D.border}`, borderRadius:4, background:D.surface, color:D.textSub, fontSize:12, cursor:"pointer", padding:0 }}>-</button>
              </div>
            </div>
          ))}
        </div>
        <button onClick={guardarCampo} disabled={!newNombre.trim()}
          style={{ width:"100%", padding:"12px", border:"none", borderRadius:10, background:newNombre.trim()?D.gold:"#555", color:"#000", fontSize:14, fontWeight:700, cursor:newNombre.trim()?"pointer":"default" }}>
          ✓ Guardar campo
        </button>
      </div>
    );
  }

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
      {Object.entries(todosLosCampos).map(([key, c]) => (
        <div key={key} style={{ display:"flex", alignItems:"center", gap:6 }}>
          <button onClick={() => setCampo(key)} style={{ flex:1, padding:"10px 14px", border:`1px solid ${campo===key?D.gold:D.border}`, borderRadius:10, background:campo===key?D.goldDim:"transparent", color:campo===key?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer", textAlign:"left" }}>
            {campo===key?"✓ ":""}{c.nombre}
            {c.custom && <span style={{ fontSize:10, color:D.textDim, marginLeft:6 }}>personalizado</span>}
          </button>
          {c.custom && (
            <button onClick={(e) => eliminarCampo(key, e)} style={{ padding:"8px 10px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:11, cursor:"pointer", flexShrink:0 }}>🗑️</button>
          )}
        </div>
      ))}
      <button onClick={() => setAddingCampo(true)} style={{ width:"100%", padding:"10px 14px", border:`1px dashed ${D.gold}`, borderRadius:10, background:"transparent", color:D.gold, fontSize:13, fontWeight:600, cursor:"pointer", textAlign:"left" }}>
        ➕ Agregar campo personalizado
      </button>
    </div>
  );
}

function getBadge(s, par) {
  const d = s - par;
  if (d <= -2) return { label:"Eagle",  bg:"#D6E4F7", fg:"#1A4A8A" };
  if (d === -1) return { label:"Birdie", bg:"#D4EDD8", fg:"#1A5C24" };
  if (d === 0)  return { label:"Par",    bg:"#EEE8DC", fg:"#6B6150" };
  if (d === 1)  return { label:"Bogey",  bg:"#FFF0D4", fg:"#8A4A00" };
  if (d === 2)  return { label:"Doble",  bg:"#FFE0D4", fg:"#8A2A00" };
  return { label:"+"+d, bg:"#FFDBDB", fg:"#C62828" };
}

// Notación tradicional de golf
function ScoreCell({ s, par, size = 24, isSalida = false }) {
  const starOverlay = isSalida ? (
    <span style={{ position:"absolute", top:-5, right:-4, fontSize:9, color:"#1A5C24", lineHeight:1, fontWeight:900 }}>★</span>
  ) : null;

  if (s === null || s === undefined) return (
    <div style={{ width:size, height:size, display:"flex", alignItems:"center", justifyContent:"center", fontSize:size*0.45, color:D.textDim, margin:"0 auto", position:"relative" }}>
      -{starOverlay}
    </div>
  );
  const d = s - par;
  const fs = Math.round(size * 0.46);
  const base = { width:size, height:size, display:"flex", alignItems:"center", justifyContent:"center", fontSize:fs, fontWeight:700, margin:"0 auto", position:"relative", boxSizing:"border-box", background:"transparent" };

  if (d <= -2) {
    return (
      <div style={{ ...base, borderRadius:"50%", border:`1.5px solid ${D.gold}`, outline:`1.5px solid ${D.gold}`, outlineOffset:"2px", color:D.gold }}>{s}{starOverlay}</div>
    );
  }
  if (d === -1) {
    return (
      <div style={{ ...base, borderRadius:"50%", border:`1.5px solid #1A5C24`, color:"#1A5C24" }}>{s}{starOverlay}</div>
    );
  }
  if (d === 0) {
    return (
      <div style={{ ...base, color:D.text }}>{s}{starOverlay}</div>
    );
  }
  if (d === 1) {
    return (
      <div style={{ ...base, border:`1.5px solid #C87A30`, color:"#8A4A00" }}>{s}{starOverlay}</div>
    );
  }
  if (d === 2) {
    return (
      <div style={{ ...base, border:`1.5px solid #C62828`, outline:`1.5px solid #C62828`, outlineOffset:"2px", color:"#C62828" }}>{s}{starOverlay}</div>
    );
  }
  // Triple bogey o peor
  return (
    <div style={{ ...base, border:`1.5px solid #7B0000`, outline:`1.5px solid #7B0000`, outlineOffset:"2px", color:"#7B0000", fontWeight:900 }}>{s}{starOverlay}</div>
  );
}

// Leyenda de notación de golf
function ScoreLegend() {
  const items = [
    { d:-2, label:"Eagle", s:2, par:4 },
    { d:-1, label:"Birdie", s:3, par:4 },
    { d:0,  label:"Par",    s:4, par:4 },
    { d:1,  label:"Bogey",  s:5, par:4 },
    { d:2,  label:"Doble",  s:6, par:4 },
    { d:3,  label:"Triple+",s:7, par:4 },
  ];
  return (
    <div style={{ display:"flex", flexWrap:"wrap", gap:8, justifyContent:"center", padding:"10px 0 4px", borderTop:`1px solid ${D.border}`, marginTop:8 }}>
      {items.map(it => (
        <div key={it.label} style={{ display:"flex", alignItems:"center", gap:4 }}>
          <ScoreCell s={it.s} par={it.par} size={20} />
          <span style={{ fontSize:9, color:D.textSub }}>{it.label}</span>
        </div>
      ))}
    </div>
  );
}

function Card({ children, style = {} }) {
  return (
    <div style={{ background:D.card, border:`1px solid ${D.border}`, borderRadius:16, padding:16, marginBottom:12, ...style }}>
      {children}
    </div>
  );
}

function SLabel({ children }) {
  return <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:2, marginBottom:10 }}>{children}</div>;
}

function Btn({ children, onClick, disabled, outline, danger, style = {} }) {
  return (
    <button onClick={onClick} disabled={disabled} style={{ width:"100%", padding:14, border:outline ? `1px solid ${danger?D.danger:D.gold}` : "none", borderRadius:12, fontSize:15, fontWeight:700, cursor:disabled?"default":"pointer", marginTop:6, background:outline ? "transparent" : danger ? D.danger : `linear-gradient(135deg,${D.gold},${D.goldLight})`, color:outline ? (danger?D.danger:D.gold) : "#FFFFFF", opacity:disabled?0.4:1, ...style }}>
      {children}
    </button>
  );
}

function TabBar({ tabs, active, onChange }) {
  return (
    <div style={{ display:"flex", gap:6, marginBottom:14 }}>
      {tabs.map(t => (
        <button key={t.key} onClick={() => onChange(t.key)} style={{ flex:1, padding:"9px 4px", border:`1px solid ${active===t.key?D.gold:D.border}`, borderRadius:10, background:active===t.key?D.goldDim:D.surface, color:active===t.key?D.gold:D.textSub, fontSize:11, fontWeight:700, cursor:"pointer" }}>
          {t.label}
        </button>
      ))}
    </div>
  );
}

function Pill({ active, danger, onClick, children }) {
  return (
    <div onClick={onClick} style={{ display:"flex", alignItems:"center", gap:6, padding:"7px 14px", border:`1px solid ${active?D.gold:danger?D.danger:D.border}`, borderRadius:20, background:active?D.goldDim:"transparent", color:active?D.gold:danger?D.danger:D.textSub, fontSize:13, fontWeight:600, cursor:"pointer", userSelect:"none" }}>
      {children}
    </div>
  );
}

function calcMarcasPts(players, marcas) {
  const marcasArr = Array.isArray(marcas) ? marcas : Object.values(marcas||{});
  const safeP = players.map(p => p != null && typeof p === "object" ? p : {});
  return safeP.map((p, pi) => {
    // Ventaja de marcas por HC (modo "Aleatorio con Ventaja Marcas")
    let pts = p.marcasVentaja ?? 0;
    marcasArr.forEach(h => {
      if (!h) return;
      const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
      MARCAS_MULTI.forEach(m => { if (multi[pi]?.[m.key]) pts += m.pts; });
      if (h.oyes === pi) pts += 1;
      if (h.regulation === pi) pts += 1;
    });
    return pts;
  });
}

function calcMarcasResumen(players, marcas) {
  // Protección: filtrar nulls — Firebase puede dejar huecos en arrays cuando se editan grupos
  const safeP = (Array.isArray(players) ? players : Object.values(players||{}))
    .map(p => p != null && typeof p === "object" ? p : null);
  const playsMarcas = (p) => p ? (p.opts ? p.opts.marcas !== false : true) : false;
  const eventos = [];
  // Marcas de ventaja (otorgadas por HC) — se muestran primero como evento especial
  safeP.forEach(p => {
    if (!p || !playsMarcas(p)) return;
    const mv = p.marcasVentaja ?? 0;
    for (let i = 0; i < mv; i++) {
      eventos.push({ hole: 0, label: "⭐ Ventaja HC", playerName: p.name, pts: 1 });
    }
  });
  const marcasArr = Array.isArray(marcas) ? marcas : Object.values(marcas||{});
  marcasArr.forEach((h, hi) => {
    if (!h) return;
    const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
    MARCAS_MULTI.forEach(m => {
      safeP.forEach((p, pi) => {
        if (p && multi[pi]?.[m.key] && playsMarcas(p)) eventos.push({ hole:hi+1, label:m.label, playerName:p.name, pts:m.pts });
      });
    });
    if (h.oyes !== null && h.oyes !== undefined && playsMarcas(safeP[h.oyes])) eventos.push({ hole:hi+1, label:"⛳ O'Yes", playerName:safeP[h.oyes]?.name||"—", pts:1 });
    if (h.regulation !== null && h.regulation !== undefined && playsMarcas(safeP[h.regulation])) eventos.push({ hole:hi+1, label:"✅ Regulation", playerName:safeP[h.regulation]?.name||"—", pts:1 });
  });
  return eventos.sort((a,b) => a.hole - b.hole);
}

// Agrupa eventos de marcas por jugador: [{name, count, ptsTotal}] ordenado por count desc
function calcMarcasOtorgadas(eventos) {
  const map = {};
  eventos.forEach(ev => {
    if (!map[ev.playerName]) map[ev.playerName] = { name:ev.playerName, count:0, ptsTotal:0 };
    map[ev.playerName].count += 1;
    map[ev.playerName].ptsTotal += (ev.pts ?? 1);
  });
  return Object.values(map).sort((a,b) => b.count - a.count || b.ptsTotal - a.ptsTotal);
}

// Cuántos jugadores participan en marcas (para calcular cobro por marca)
function nActivosMarcas(players) {
  const arr = Array.isArray(players) ? players : Object.values(players||{});
  return arr.filter(p => p != null && typeof p === "object"
    && p.opts?.score !== false
    && p.opts?.marcas !== false).length || arr.filter(p => p != null && typeof p === "object").length;
}

// Cuenta marcas otorgadas (eventos planos) por jugador — cada marca vale $marcaVal fijo
function calcMarcasCount(players, marcas) {
  const safeP = players.map(p => p != null && typeof p === "object" ? p : {});
  const marcasArr = Array.isArray(marcas) ? marcas : Object.values(marcas||{});
  return safeP.map((p, pi) => {
    let count = 0;
    marcasArr.forEach(h => {
      if (!h) return;
      const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
      MARCAS_MULTI.forEach(m => { if (multi[pi]?.[m.key]) count += 1; });
      if (h.oyes === pi) count += 1;
      if (h.regulation === pi) count += 1;
    });
    return count;
  });
}

// Reconcilia birdie/eagle en marcas basándose en el score FINAL vs par.
// Esto corrige el caso donde el score se ajustó después de avanzar de hoyo
// (changeScore solo auto-detecta en el hoyo activo).
// No toca oyes/regulation/sandy/holeout — esos son eventos manuales.
function reconciliarMarcasBirdieEagle(marcas, scores, pars) {
  if (!marcas || !scores || !pars) return marcas;
  const marcasArr = Array.isArray(marcas) ? marcas : Object.values(marcas||{});
  return marcasArr.map((h, hi) => {
    if (!h) return h;
    const par = pars[hi];
    if (!par) return h;
    const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
    const newMulti = multi.map((row, pi) => {
      if (!row) return row;
      const sc = scores[pi]?.[hi];
      if (sc == null) return row; // sin score registrado: no tocar
      const diff = sc - par;
      let nr = { ...row };
      // Recalcular birdie, eagle, holeinone basado en score final
      nr.holeinone = sc === 1;
      nr.eagle = !nr.holeinone && diff <= -2;
      nr.birdie = !nr.holeinone && !nr.eagle && diff === -1;
      // Si no es birdie/eagle/HiO, limpiar sandy/holeout si es bogey+
      if (diff >= 1) { nr.sandy = false; nr.holeout = false; }
      return nr;
    });
    return { ...h, multi: newMulti };
  });
}

function calcMarcasMoney(players, marcas, marcaVal) {
  const safeP = players.map(p => p != null && typeof p === "object" ? p : { opts:{score:false,marcas:false} });
  // Puntos ponderados: birdie=2pts, eagle=6pts, HiO=10pts, oyes/regulation/ventaja=1pt cada uno
  // Cada punto vale $marcaVal; cada jugador paga $marcaVal por cada punto del ganador
  const pts = calcMarcasPts(safeP, marcas);
  const playsMarcas = safeP.map(p => {
    if (p.opts?.score === false) return false;
    return p.opts ? p.opts.marcas !== false : true;
  });
  const nActivos = playsMarcas.filter(Boolean).length;
  return safeP.map((_, i) => {
    if (!playsMarcas[i]) return 0;
    // Cobro: mis puntos × $marcaVal × (n-1 jugadores que me pagan)
    const cobro = pts[i] * marcaVal * (nActivos - 1);
    // Pago: por cada punto de los demás, pago $marcaVal
    const pago = safeP.reduce((acc, _, j) => {
      if (i !== j && playsMarcas[j]) acc += pts[j] * marcaVal;
      return acc;
    }, 0);
    return cobro - pago;
  });
}

function calcTarjetasMoney(players, tarjetas, tarjetaVal) {
  const safeP = players.map(p => p != null && typeof p === "object" ? p : { opts:{score:false,tarjetas:false} });
  const count = safeP.map((_, i) => {
    let c = 0;
    TARJETAS.forEach(t => {
      if (t.key === "anaconda") return;
      const owner = tarjetas[t.key];
      if (Array.isArray(owner)) {
        if (owner.includes(i)) c += 1 / owner.length;
      } else if (owner === i) c += 1;
    });
    return c;
  });
  const playsTarjetas = safeP.map(p => {
    if (p.opts?.score === false) return false;
    return p.opts ? p.opts.tarjetas !== false : true;
  });
  return safeP.map((_, i) => {
    if (!playsTarjetas[i]) return 0;
    let b = 0;
    safeP.forEach((_, j) => {
      if (i !== j && playsTarjetas[j]) { b -= count[i]*tarjetaVal; b += count[j]*tarjetaVal; }
    });
    return Math.round(b);
  });
}

function calcMoney(players, scores, apuesta, extraPot = 0, nHoles = 18) {
  // Protección: filtrar nulls manteniendo índices sincronizados
  const safeP = players.map(p => p != null && typeof p === "object" ? p : { hc:0, opts:{score:false,marcas:false,tarjetas:false} });
  const safeSc = scores.map((s,i) => Array.isArray(s) ? s : []);
  const playsScore = safeP.map(p => p.opts ? p.opts.score !== false : true);
  const idxIn = safeP.map((_, i) => i).filter(i => playsScore[i]);
  const n = idxIn.length;
  // HC proporcional: 9 hoyos = HC/2, 18 hoyos = HC completo
  const hcEfectivo = (p) => nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0);
  const nets = safeP.map((p, i) => (safeSc[i].length ? safeSc[i].reduce((a, b) => a+(b||0), 0) : 0) - hcEfectivo(p));
  if (n < 2) {
    return { nets, fi:[], si:[], pot:0, money: players.map(() => 0) };
  }
  // El pozo incluye la apuesta de los abandonados con castigo
  const pot = apuesta * n + extraPot;
  const netsIn = idxIn.map(i => nets[i]);
  const uniq = [...new Set(netsIn)].sort((a, b) => a-b);
  const f = uniq[0], s = uniq[1];
  const fi = idxIn.filter(i => nets[i] === f);
  const si = s !== undefined ? idxIn.filter(i => nets[i] === s) : [];
  const loserIdxs = idxIn.filter(i => nets[i] !== f);
  // Perdedores activos + pozo extra de abandonados
  const totalFromLosers = apuesta * loserIdxs.length + extraPot;
  return { nets, fi, si, pot, money: safeP.map((_, i) => {
    if (!playsScore[i]) return 0;
    if (n <= 9) {
      if (fi.includes(i)) return Math.round(totalFromLosers / fi.length);
      return -apuesta;
    }
    if (fi.length > 1) {
      if (fi.includes(i)) return Math.round(totalFromLosers / fi.length);
      return -apuesta;
    }
    // 10+ con 1ro y 2do distintos: 60/40 del pozo total
    if (fi.includes(i)) return Math.round(pot * 0.6) - apuesta;
    if (si.includes(i)) return Math.round((pot * 0.4) / si.length) - apuesta;
    return -apuesta;
  })};
}

// ── Marcas de ventaja por HC ──────────────────────────────────────────────
// Regla: 1 punto de marca por cada 3 de HC (redondeado hacia abajo)
// HC efectivo para este cálculo = HC real (ya viene el HC de la DB, no dividido)
// Tope de HC "libre" (movible arriba/abajo): 6 en 9h, 12 en 18h
// Jugadores con HC > tope libre (HC "bloqueado"): solo pueden bajar, no subir
// hasta que alcancen HC ≤ 5 (9h) / HC ≤ 10 (18h), momento en que se desbloquean
const HC_TOPE_LIBRE_9H  = 6;   // tope máximo normal 9 hoyos (antes 5)
const HC_TOPE_LIBRE_18H = 12;  // tope máximo normal 18 hoyos (antes 10)
const HC_DESBLOQUEO_9H  = 5;   // cuando HC baja a este valor, puede volver a subir
const HC_DESBLOQUEO_18H = 10;

// Devuelve cuántas marcas de ventaja corresponden al HC del jugador
function marcasVentajaPorHC(hc) {
  if (hc <= 2) return 0;
  return Math.min(3, Math.floor(hc / 3));
}

// ¿Está este jugador en modo "HC bloqueado" (no puede subir)?
// Se activa cuando el HC fue asignado por encima del tope libre
// Se desbloquea cuando baja al umbral de desbloqueo
function hcEstaBloqueado(p, nHoles) {
  const tope = nHoles <= 9 ? HC_TOPE_LIBRE_9H : HC_TOPE_LIBRE_18H;
  // El flag hcBloqueado se guarda en la DB; si no existe, se infiere del HC actual
  if (p.hcBloqueado === true) return true;
  if (p.hcBloqueado === false) return false;
  // Sin flag: comparar HC efectivo (ya en escala del torneo) contra el tope
  const hcEf = nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0);
  return hcEf > tope;
}

function calcHC(players, scores, si = [], nHoles = 18) {
  // Protección: reemplazar nulls por objetos vacíos
  const safeP = players.map(p => p != null && typeof p === "object" ? p : { hc:0, id:`_null_${Math.random()}`, name:"" });
  const safeSc = scores.map(s => Array.isArray(s) ? s : []);
  const hcEfectivo = (p) => nHoles <= 9 ? Math.ceil((p?.hc ?? 0) / 2) : (p?.hc ?? 0);
  const nets = safeP.map((p, i) => (safeSc[i].length ? safeSc[i].reduce((a, b) => a+(b||0), 0) : 0) - hcEfectivo(p));
  const fnet = Math.min(...nets);
  const fi = nets.reduce((a, v, i) => v===fnet ? [...a,i] : a, []);
  const ganadores = [...new Set([...fi, ...si])];
  const deltas = {};
  safeP.forEach(p => { deltas[p.id] = 0; });

  // Tope libre según número de hoyos
  const hcTope = nHoles <= 9 ? HC_TOPE_LIBRE_9H : HC_TOPE_LIBRE_18H;
  const hcDesbloqueo = nHoles <= 9 ? HC_DESBLOQUEO_9H : HC_DESBLOQUEO_18H;
  const deltaGanadorBaja = nHoles <= 9 ? 2 : 1;
  const deltaPerderSube  = nHoles <= 9 ? 2 : 1;

  let ganadorHC0 = false;
  ganadores.forEach(wi => {
    const w = safeP[wi];
    if (!w) return; // índice fuera de rango — ignorar
    if ((w.hc ?? 0) === 0) {
      ganadorHC0 = true;
    } else {
      // Ganador siempre puede bajar (bloqueados o no)
      deltas[w.id] -= deltaGanadorBaja;
    }
  });

  if (ganadorHC0) {
    safeP.forEach((p, i) => {
      if (!ganadores.includes(i)) {
        const hcActual = p.hc ?? 0;
        // Comparar HC efectivo (en escala del torneo) contra el tope, igual que hcEstaBloqueado
        const hcEf = hcEfectivo(p);
        const bloqueado = hcEstaBloqueado(p, nHoles);
        // Bloqueados no suben — solo los desbloqueados y cuyo HC efectivo está bajo el tope
        // hcTopeRaw: el HC raw máximo que puede tener (en 18H = hcTope; en 9H = hcTope*2 porque ef=ceil(raw/2))
        const hcTopeRaw = nHoles <= 9 ? hcTope * 2 : hcTope;
        if (!bloqueado && hcEf < hcTope) {
          const nuevoHC = hcActual + deltaPerderSube;
          deltas[p.id] = Math.min(nuevoHC, hcTopeRaw) - hcActual;
        }
      }
    });
  }

  return safeP.map(p => ({
    ...p,
    before: p.hc ?? 0,
    delta: deltas[p.id] ?? 0,
    after: Math.max(0, (p.hc ?? 0) + (deltas[p.id] ?? 0)),
    // Si bajó al umbral de desbloqueo, quitar el bloqueo
    hcBloqueado: (() => {
      const hcNew = Math.max(0, (p.hc ?? 0) + (deltas[p.id] ?? 0));
      if (p.hcBloqueado === true && hcNew <= hcDesbloqueo) return false; // se desbloquea
      return p.hcBloqueado ?? false;
    })(),
  }));
}

function calcOrden(players, scores, pars, currentHole) {
  if (currentHole === 0) return players.map((_, i) => i);
  return players.map((_, i) => i).sort((a, b) => {
    // Compara el resultado del hoyo anterior; si hay empate, retrocede hoyo por hoyo
    // hasta encontrar diferencia (desempate por hoyos previos, no por acumulado total)
    for (let h = currentHole - 1; h >= 0; h--) {
      const sa = scores[a][h] ?? pars[h];
      const sb = scores[b][h] ?? pars[h];
      if (sa !== sb) return sa - sb;
    }
    return 0; // empate total en todos los hoyos jugados
  });
}

// ─── EXPORTAR CSV ────────────────────────────────
function exportarCSV(nombreArchivo, filas) {
  // filas = [ [col1, col2, ...], ... ] — primera fila = encabezados
  const esc = (v) => {
    const s = String(v ?? "");
    // Si contiene coma, comillas o salto de línea, rodear con comillas y escapar las internas
    return s.includes(",") || s.includes('"') || s.includes("\n") ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = filas.map(r => r.map(esc).join(",")).join("\n");
  const blob = new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8;" }); // BOM para Excel
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${nombreArchivo}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

// ─── SPLASH SCREEN ────────────────────────────────
function SplashScreen({ phase, appStyle }) {
  const IMG = "https://images.unsplash.com/photo-1587174486073-ae5e5cff23aa?w=800&q=80";
  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center",
      background:"#0A1A0A", position:"relative", overflow:"hidden",
      opacity: phase === 2 ? 0 : 1, transition: phase === 2 ? "opacity 0.7s ease" : "none" }}>
      {/* Imagen real de campo de golf */}
      <div style={{ position:"absolute", inset:0 }}>
        <img src={IMG} alt="" style={{ width:"100%", height:"100%", objectFit:"cover", objectPosition:"center" }}
          onError={e => { e.target.style.display="none"; }} />
        {/* Overlay oscuro para legibilidad */}
        <div style={{ position:"absolute", inset:0, background:"linear-gradient(180deg, rgba(0,0,0,0.35) 0%, rgba(0,0,0,0.55) 50%, rgba(0,0,0,0.7) 100%)" }} />
      </div>
      {/* Contenido central */}
      <div style={{ position:"relative", zIndex:1, textAlign:"center" }}>
        <div style={{ fontSize:88, fontWeight:900, letterSpacing:-4, color:D.gold,
          textShadow:"0 4px 24px rgba(0,0,0,0.8), 0 0 40px #9A6F0066" }}>
          H19
        </div>
        <div style={{ width: phase >= 1 ? 160 : 0, height:2,
          background:`linear-gradient(90deg, transparent, ${D.gold}, transparent)`,
          margin:"8px auto 16px", transition:"width 0.6s ease" }} />
        <div style={{ fontSize:16, fontWeight:600, color:"#FFFFFF", letterSpacing:3, textTransform:"uppercase",
          opacity: phase >= 1 ? 1 : 0, transform: phase >= 1 ? "translateY(0)" : "translateY(12px)",
          transition:"opacity 0.5s ease 0.1s, transform 0.5s ease 0.1s",
          textShadow:"0 2px 8px rgba(0,0,0,0.8)" }}>
          Welcome to H19 Golf
        </div>
        <div style={{ fontSize:18, color:"#FFD97D", letterSpacing:2, marginTop:8,
          opacity: phase >= 1 ? 1 : 0, transition:"opacity 0.5s ease 0.3s",
          textShadow:"0 1px 4px rgba(0,0,0,0.8)" }}>
          ⛳ Chacales Team
        </div>
      </div>
      {/* Dots decorativos */}
      <div style={{ position:"absolute", bottom:40, left:"50%", transform:"translateX(-50%)",
        display:"flex", gap:6, opacity: phase >= 1 ? 0.8 : 0, transition:"opacity 0.5s ease 0.4s" }}>
        {[0,1,2].map(i => (
          <div key={i} style={{ width: i===1 ? 20 : 6, height:4, borderRadius:2,
            background:D.gold, opacity: i===1 ? 1 : 0.5 }} />
        ))}
      </div>
    </div>
  );
}

// ─── SPECTATOR VIEW ───────────────────────────────
function SpectatorView({ rondaId }) {
  const [ronda, setRonda] = useState(null);
  const [histData, setHistData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showSplash, setShowSplash] = useState(true);
  const [splashPhase, setSplashPhase] = useState(0);
  const [distGreen, setDistGreen] = useState(null);
  const [distWaypoint, setDistWaypoint] = useState(null);
  const [gpsError, setGpsError] = useState("");
  const [gpsLoading, setGpsLoading] = useState(false);

  useEffect(() => {
    const r = ref(db, `rondas/${rondaId}`);
    const unsub = onValue(r, snap => {
      setRonda(snap.exists() ? snap.val() : null);
      setLoading(false);
    });
    return () => unsub();
  }, [rondaId]);

  useEffect(() => {
    const h = ref(db, `historial/${rondaId}`);
    const unsub = onValue(h, snap => {
      setHistData(snap.exists() ? snap.val() : null);
    });
    return () => unsub();
  }, [rondaId]);

  useEffect(() => { setDistGreen(null); setDistWaypoint(null); setGpsError(""); }, [ronda?.hole]);

  // Splash animation — más corto para espectadores (2s total)
  useEffect(() => {
    setTimeout(() => setSplashPhase(1), 400);
    setTimeout(() => setSplashPhase(2), 1600);
    setTimeout(() => setShowSplash(false), 2200);
  }, []);

  const appStyle = { fontSize:14, fontFamily:"-apple-system,sans-serif", color:D.text, background:D.bg, minHeight:"100vh", maxWidth:420, margin:"0 auto" };

  if (showSplash) {
    return <SplashScreen phase={splashPhase} appStyle={{ fontSize:14, fontFamily:"-apple-system,sans-serif", color:D.text, background:D.bg, minHeight:"100vh", maxWidth:420, margin:"0 auto" }} />;
  }

  if (loading) {
    return (
      <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12 }}>
        <div style={{ fontSize:32 }}>⛳</div>
        <div style={{ color:D.gold, fontWeight:700 }}>Conectando...</div>
      </div>
    );
  }

  if (!ronda || !ronda.players || !ronda.scores) {
    return (
      <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12 }}>
        <div style={{ fontSize:32 }}>🏌️</div>
        <div style={{ color:D.textSub }}>Ronda no encontrada</div>
      </div>
    );
  }

  const { players: _players, scores: _scores, pars, hole, campo, tarjetas, marcas, status, apuesta, marcaVal, tarjetaVal } = ronda;
  const players = Array.isArray(_players) ? _players : Object.values(_players||{});
  const scores = Array.isArray(_scores) ? _scores : Object.values(_scores||{});
  // nHoles: de ronda activa, de historial, o inferir de pars
  const svNHoles = ronda.nHoles || histData?.nHoles || (pars ? (Array.isArray(pars)?pars:Object.values(pars)).length : 18);
  const nets = players.map((p, i) => (toArr(scores[i])).reduce((a,v)=>a+(v||0),0) - hcEf(p.hc, svNHoles));
  const ranked = players.map((p, i) => ({ ...p, net:nets[i], gross:(toArr(scores[i])).reduce((a,v)=>a+(v||0),0) })).sort((a,b)=>a.net-b.net);
  const campoNombre = CAMPOS[campo]?.nombre || campo;

  const medirDistancia = () => {
    const green = getGreenCoord(campo, hole||0);
    if (!green) { setGpsError("Este campo no tiene GPS configurado para este hoyo"); return; }
    if (!navigator.geolocation) { setGpsError("Tu navegador no soporta GPS"); return; }
    setGpsLoading(true); setGpsError(""); setDistGreen(null); setDistWaypoint(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const yd = distanciaYardas(pos.coords.latitude, pos.coords.longitude, green.lat, green.lng);
        setDistGreen(yd);
        const wp = getWaypoint(campo, hole||0);
        if (wp) {
          const ydw = distanciaYardas(pos.coords.latitude, pos.coords.longitude, wp.lat, wp.lng);
          setDistWaypoint({ label:wp.label, yards:ydw });
        }
        setGpsLoading(false);
      },
      (err) => {
        setGpsError(err.code === 1 ? "Activa el permiso de ubicación para usar el GPS" : "No se pudo obtener tu ubicación");
        setGpsLoading(false);
      },
      { enableHighAccuracy:true, timeout:10000, maximumAge:5000 }
    );
  };


  // ── DINERO EN VIVO (estimado con hoyos no jugados = par) ──
  const liveMoney = (() => {
    if (!pars || !apuesta) return null;
    const fullSc = players.map((_, i) => pars.map((par, h) => {
      const v = toArr(scores[i])[h];
      return v===null||v===undefined ? par : v;
    }));
    const r = calcMoney(players, fullSc, apuesta, 0, svNHoles);
    const marcasReconciled = reconciliarMarcasBirdieEagle(marcas||[], fullSc, pars);
    const mMoney = calcMarcasMoney(players, marcasReconciled, marcaVal||0);
    const mPtsRaw = calcMarcasPts(players, marcasReconciled);
    const mPts = players.map((p,i) => (p.opts?.marcas === false) ? 0 : mPtsRaw[i]);
    const tMoney = tarjetas ? calcTarjetasMoney(players, tarjetas, tarjetaVal||0) : players.map(()=>0);
    const tCount = players.map((p,i) => (p.opts?.tarjetas === false) ? 0 : (tarjetas ? TARJETAS.filter(t=>tarjetas[t.key]===i).length : 0));
    return players.map((p,i) => {
      const noScore = p.opts?.score === false;
      const sm = noScore ? 0 : (r.money[i] ?? 0);
      const mm = noScore ? 0 : (mMoney[i] ?? 0);
      const tm = noScore ? 0 : (tMoney[i] ?? 0);
      return { name:p.name, scoreMoney:sm, marcasMoney:mm, marcasPts: noScore ? 0 : (mPts[i]??0), marcasVentaja: p.marcasVentaja??0, tarjetasMoney:tm, tarjetasCount: noScore ? 0 : tCount[i], total:sm+mm+tm };
    }).sort((a,b)=>b.total-a.total);
  })();

  // ── VISTA COMPLETA DE RESULTADOS FINALES (cuando hay historial guardado) ──
  if (status === "finalizada" && histData && histData.jugadores) {
    const jr = histData.jugadores.slice().sort((a,b) => a.neto - b.neto);
    const winner = jr[0];
    return (
      <div style={appStyle}>
        <div style={{ background:`linear-gradient(135deg,#FDF8EE,#F5EDD0)`, borderBottom:`1px solid ${D.gold}44`, padding:"28px 16px", textAlign:"center", marginBottom:16 }}>
          <div style={{ fontSize:36, marginBottom:8 }}>🏆</div>
          <div style={{ fontSize:11, color:D.gold, letterSpacing:2, textTransform:"uppercase", marginBottom:6 }}>{histData.nombre || campoNombre}</div>
          <div style={{ fontSize:24, fontWeight:900, color:D.text, marginBottom:4 }}>{histData.ganador}</div>
          <div style={{ fontSize:13, color:D.textSub }}>{histData.netGanador} golpes netos</div>
        </div>
        <div style={{ padding:"0 12px 32px" }}>
          <Card>
            <SLabel>📊 Clasificación final</SLabel>
            {jr.map((p, pos) => (
              <div key={p.name} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 0", borderBottom:pos<jr.length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ width:24, height:24, borderRadius:"50%", background:pos===0?D.goldDim:D.surface, border:`1px solid ${pos===0?D.gold:D.border}`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:900, color:pos===0?D.gold:D.textSub }}>{pos+1}</div>
                <Avatar name={p.name} id={p.name} size={32} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:14, fontWeight:600 }}>{p.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>HC {hcEf(p.hc, svNHoles)}{svNHoles<=9?" (de "+p.hc+")":""} · {p.bruto} bruto</div>
                </div>
                <div style={{ textAlign:"right" }}>
                  <div style={{ fontSize:18, fontWeight:900, color:pos===0?D.gold:D.text }}>{p.neto}</div>
                  <div style={{ fontSize:10, color:D.textSub }}>neto</div>
                </div>
              </div>
            ))}
          </Card>

          <Card>
            <SLabel>💰 Resumen por jugador</SLabel>
            {jr.map((p, pos) => (
              <div key={p.name} style={{ padding:"10px 0", borderBottom:pos<jr.length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
                  <div style={{ fontSize:13, fontWeight:700 }}>{p.name}</div>
                  <div style={{ fontSize:14, fontWeight:900, color:p.total>=0?D.success:D.danger }}>{p.total>=0?`+$${p.total}`:`-$${Math.abs(p.total)}`}</div>
                </div>
                <div style={{ fontSize:11, color:D.textSub }}>Score {"$"+String(p.scoreMoney)} · Marcas {"$"+String(p.marcasMoney)} ({p.marcasPts}pts{p.marcasVentaja>0?` incl. ⭐×${p.marcasVentaja}`:""}) · Tarjetas {"$"+String(p.tarjetasMoney)} ({p.tarjetasCount})</div>
              </div>
            ))}
          </Card>

          {histData.marcas && histData.playerNames && (() => {
            const psHist = histData.playerNames.map((n,i)=>({name:n, opts:histData.playerOptsArr?.[i]}));
            const eventos = calcMarcasResumen(psHist, histData.marcas);
            const otorgadas = calcMarcasOtorgadas(eventos);
            const marcaValHist = histData.marcaVal ?? 10;
            const nActHist = Math.max(nActivosMarcas(psHist), 1);
            return eventos.length > 0 ? (
              <Card>
                <SLabel>⭐ Resumen de marcas</SLabel>
                {/* Marcas otorgadas por jugador */}
                {otorgadas.length > 0 && (
                  <div style={{ marginBottom:10, padding:"8px 10px", background:D.bg, borderRadius:8, border:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Marcas otorgadas</div>
                    {otorgadas.map((o,i) => (
                      <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0", borderBottom:i<otorgadas.length-1?`1px solid ${D.border}44`:"none" }}>
                        <div style={{ flex:1, fontSize:12, fontWeight:600 }}>{o.name}</div>
                        <div style={{ fontSize:11, color:D.textSub }}>{o.count} marca{o.count!==1?"s":""}</div>
                        <div style={{ fontSize:12, fontWeight:700, color:D.gold, minWidth:52, textAlign:"right" }}>+${(o.ptsTotal * marcaValHist * (nActHist-1)).toFixed(0)}</div>
                      </div>
                    ))}
                  </div>
                )}
                {/* Detalle hoyo por hoyo */}
                {eventos.map((ev, i) => (
                  <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"6px 0", borderBottom:i<eventos.length-1?`1px solid ${D.border}`:"none" }}>
                    <div style={{ fontSize:11, color:D.textDim, width:42 }}>{ev.hole>0?`Hoyo ${ev.hole}`:"HC"}</div>
                    <div style={{ flex:1, fontSize:12 }}>{ev.label}</div>
                    <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>{ev.playerName}</div>
                  </div>
                ))}
              </Card>
            ) : null;
          })()}

          {histData.scoresPorHoyo && histData.pars && (
            <Card>
              <SLabel>🏌️ Tarjeta hoyo por hoyo</SLabel>
              <div style={{ overflowX:"auto" }}>
                <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11, minWidth:histData.pars.length*32+90 }}>
                  <thead>
                    <tr>
                      <th style={{ textAlign:"left", padding:"4px 6px", color:D.textSub, position:"sticky", left:0, background:D.surface }}>Hoyo</th>
                      {histData.pars.map((par, h) => (
                        <th key={h} style={{ padding:"4px 4px", color:D.textDim, fontWeight:600, minWidth:28 }}>{h+1}</th>
                      ))}
                      <th style={{ padding:"4px 6px", color:D.gold, fontWeight:700 }}>Tot</th>
                    </tr>
                    <tr>
                      <td style={{ padding:"2px 6px", color:D.textDim, fontSize:10, position:"sticky", left:0, background:D.surface }}>Par</td>
                      {histData.pars.map((par, h) => (
                        <td key={h} style={{ textAlign:"center", padding:"2px 4px", color:D.textDim, fontSize:10 }}>{par}</td>
                      ))}
                      <td style={{ textAlign:"center", padding:"2px 6px", color:D.textDim, fontSize:10, fontWeight:700 }}>{histData.pars.reduce((a,b)=>a+b,0)}</td>
                    </tr>
                  </thead>
                  <tbody>
                    {(histData.playerNames||[]).map((name, pi) => {
                      const row = histData.scoresPorHoyo[pi] || [];
                      const tot = row.reduce((a,b)=>a+(b||0),0);
                      return (
                        <tr key={name} style={{ borderTop:`1px solid ${D.border}` }}>
                          <td style={{ padding:"5px 6px", fontWeight:600, position:"sticky", left:0, background:D.surface, whiteSpace:"nowrap" }}>{name}</td>
                          {row.map((s, h) => (
                            <td key={h} style={{ textAlign:"center", padding:"3px 1px" }}>
                              <ScoreCell s={s??null} par={histData.pars[h]} size={22} />
                            </td>
                          ))}
                          <td style={{ textAlign:"center", padding:"5px 6px", fontWeight:900, color:D.gold }}>{tot}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <ScoreLegend />
              </div>
            </Card>
          )}

          {tarjetas && (
            <Card>
              <SLabel>🃏 Resumen de tarjetas</SLabel>
              {TARJETAS.map((tj, idx) => {
                const owner = tarjetas[tj.key];
                return (
                  <div key={tj.key} style={{ display:"flex", alignItems:"center", gap:8, padding:"6px 0", borderBottom:idx<TARJETAS.length-1?`1px solid ${D.border}`:"none" }}>
                    <div style={{ flex:1, fontSize:12 }}>{tj.label}</div>
                    {owner !== null && owner !== undefined
                      ? <div style={{ fontSize:12, fontWeight:700, color:D.danger }}>{players[owner]?.name||"—"}</div>
                      : <div style={{ fontSize:11, color:D.textDim }}>Sin dueño</div>
                    }
                  </div>
                );
              })}
            </Card>
          )}

          {histData.hcUpdates && histData.hcUpdates.length > 0 && (
            <Card>
              <SLabel>📈 Ajuste de handicaps</SLabel>
              {histData.hcUpdates.map((u, i) => {
                const up=u.delta>0, dn=u.delta<0;
                return (
                  <div key={u.name} style={{ display:"flex", alignItems:"center", gap:8, padding:"9px 0", borderBottom:i<histData.hcUpdates.length-1?`1px solid ${D.border}`:"none" }}>
                    <Avatar name={u.name} id={u.name} size={30} />
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:13, fontWeight:600 }}>{u.name}</div>
                      <div style={{ fontSize:11, color:D.textSub }}>HC {u.before}</div>
                    </div>
                    <div style={{ fontSize:12, padding:"3px 10px", borderRadius:10, fontWeight:700, background:up?D.redBg:dn?D.greenBg:D.surface, color:up?D.danger:dn?D.success:D.textSub, border:`1px solid ${up?D.danger+"44":dn?D.success+"44":D.border}` }}>
                      {up?`+${u.delta} -> HC ${u.after}`:dn?`${u.delta} -> HC ${u.after}`:"Sin cambio"}
                    </div>
                  </div>
                );
              })}
            </Card>
          )}

          {histData.abandonos && histData.abandonos.length > 0 && (
            <Card style={{ border:`1px solid ${D.danger}44` }}>
              <SLabel>🚪 Jugadores que abandonaron</SLabel>
              {histData.abandonos.map((c, i) => (
                <div key={i} style={{ padding:"10px 0", borderBottom:i<histData.abandonos.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
                    <div style={{ fontSize:13, fontWeight:700 }}>{c.name}</div>
                    <div style={{ fontSize:14, fontWeight:900, color:D.danger }}>
                      {c.conCastigo ? "-$"+(c.scorePago+c.tarjetaPago) : "Sin castigo"}
                    </div>
                  </div>
                  {c.conCastigo && (
                    <div style={{ fontSize:11, color:D.textSub }}>
                      {"Score: $"+c.scorePago+" · Tarjeta abandono: $"+c.tarjetaPago+" (a todos los jugadores del torneo)"}
                    </div>
                  )}
                </div>
              ))}
              <div style={{ marginTop:8, paddingTop:8, borderTop:`1px solid ${D.border}` }}>
                <div style={{ fontSize:11, color:D.textSub }}>
                  {"Cada jugador activo recibe: $"+Math.round(histData.abandonos.filter(c=>c.conCastigo).reduce((a,c)=>a+c.tarjetaPago,0) / Math.max(1, histData.jugadores?.length||1))+" por tarjeta de abandono"}
                </div>
              </div>
            </Card>
          )}

          <div style={{ textAlign:"center", fontSize:11, color:D.textDim, marginTop:8 }}>Resultados finales · Vista de solo lectura</div>
        </div>
      </div>
    );
  }

  return (
    <div style={appStyle}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px", textAlign:"center" }}>
        <div style={{ fontSize:30, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:11, color:D.textSub, letterSpacing:2, textTransform:"uppercase", marginTop:2 }}>{campoNombre}</div>
        <div style={{ marginTop:8, display:"inline-flex", alignItems:"center", gap:6, padding:"4px 12px", background:status==="finalizada"?D.greenBg:D.goldDim, border:`1px solid ${status==="finalizada"?D.success:D.gold}`, borderRadius:20 }}>
          <div style={{ width:6, height:6, borderRadius:"50%", background:status==="finalizada"?D.success:D.gold }} />
          <span style={{ fontSize:11, fontWeight:700, color:status==="finalizada"?D.success:D.gold }}>
            {status==="finalizada" ? "Ronda finalizada" : "En vivo"}
          </span>
        </div>
      </div>
      <div style={{ padding:"12px 12px 32px" }}>
        {status !== "finalizada" && (
          <Card style={{ textAlign:"center", marginBottom:12 }}>
            <div style={{ fontSize:11, color:D.textSub, letterSpacing:2, textTransform:"uppercase", marginBottom:4 }}>Hoyo actual</div>
            <div style={{ fontSize:36, fontWeight:900 }}>{(hole||0)+1}</div>
            <div style={{ fontSize:13, color:D.gold, fontWeight:700 }}>PAR {(pars||[])[hole||0]||"—"}</div>
          </Card>
        )}
        {status !== "finalizada" && getGreenCoord(campo, hole||0) && (
          <Card style={{ marginBottom:12, textAlign:"center" }}>
            {distGreen !== null ? (
              <div onClick={medirDistancia} style={{ cursor:"pointer" }}>
                {distWaypoint && (
                  <div style={{ marginBottom:10, paddingBottom:10, borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.textSub, textTransform:"uppercase", letterSpacing:2, marginBottom:2 }}>📍 A {distWaypoint.label}</div>
                    <div style={{ fontSize:22, fontWeight:900, color:D.text }}>{distWaypoint.yards} <span style={{ fontSize:12, color:D.textSub, fontWeight:600 }}>yds</span></div>
                  </div>
                )}
                <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:2, marginBottom:4 }}>📍 Distancia al green</div>
                <div style={{ fontSize:32, fontWeight:900, color:D.text }}>{distGreen} <span style={{ fontSize:14, color:D.textSub, fontWeight:600 }}>yds</span></div>
                <div style={{ fontSize:10, color:D.textDim, marginTop:2 }}>Toca para actualizar</div>
              </div>
            ) : (
              <button onClick={medirDistancia} disabled={gpsLoading} style={{ width:"100%", padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                {gpsLoading ? "📍 Midiendo..." : "📍 Medir distancia al green"}
              </button>
            )}
            {gpsError && <div style={{ fontSize:11, color:D.danger, marginTop:8 }}>{gpsError}</div>}
          </Card>
        )}
        {status !== "finalizada" && pars && (
          <Card style={{ marginBottom:12 }}>
            <SLabel>🚩 Orden de salida</SLabel>
            <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
              {calcOrden(players, scores, pars, hole||0).map((pi, pos) => (
                <div key={players[pi].id} style={{ display:"flex", alignItems:"center", gap:6, padding:"5px 10px 5px 6px", background:D.goldDim, borderRadius:20, border:`1px solid ${D.gold}33` }}>
                  <div style={{ width:18, height:18, borderRadius:"50%", background:D.gold, color:"#fff", fontSize:10, fontWeight:900, display:"flex", alignItems:"center", justifyContent:"center" }}>{pos+1}</div>
                  <span style={{ fontSize:12, fontWeight:600 }}>{players[pi].name}</span>
                </div>
              ))}
            </div>
          </Card>
        )}
        <Card>
          <SLabel>📋 Marcador en vivo</SLabel>
          {pars && pars.length > 0 && players && players.length > 0 && (() => {
            const parTotal = (pars||[]).reduce((a,b)=>a+b,0);
            const fmtVs = (v) => v === null ? "-" : v === 0 ? "E" : v > 0 ? `+${v}` : `${v}`;
            const vsColor = (v) => v === null ? D.textDim : v < 0 ? D.success : v > 0 ? D.danger : D.text;
            const tablaData = players.map((pl, pi) => {
              const rowScores = scores[pi] || [];
              const jugados = toArr(rowScores).filter(s => s !== null && s !== undefined);
              const total = jugados.length > 0 ? jugados.reduce((a,b)=>a+b,0) : null;
              // Solo sumar par de hoyos jugados (no null)
              const parJugados = (rowScores||[]).reduce((sum,s,i) => s!==null&&s!==undefined ? sum+((pars||[])[i]||0) : sum, 0);
              const vsPar = total !== null ? total - parJugados : null;
              const vsParHC = vsPar !== null ? vsPar - hcEf(pl.hc, svNHoles) : null;
              return { pl, pi, rowScores, total, vsPar, vsParHC };
            }).sort((a,b) => {
              if (a.vsParHC === null && b.vsParHC === null) return 0;
              if (a.vsParHC === null) return 1;
              if (b.vsParHC === null) return -1;
              return a.vsParHC - b.vsParHC;
            });
            return (
              <div style={{ overflowX:"auto" }}>
                <table style={{ borderCollapse:"collapse", width:"100%", fontSize:11, color:D.text }}>
                  <thead>
                    <tr style={{ background:D.surface }}>
                      <td style={{ padding:"6px 6px", fontWeight:700, color:D.gold, fontSize:10, textTransform:"uppercase", letterSpacing:1, position:"sticky", left:0, background:D.surface, borderBottom:`1px solid ${D.border}`, minWidth:70 }}>Jugador</td>
                      {(pars||[]).map((_,i) => <td key={i} style={{ padding:"5px 2px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:24, fontSize:10 }}>{i+1}</td>)}
                      <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:28, borderLeft:`1px solid ${D.border}` }}>TOT</td>
                      <td style={{ padding:"5px 3px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:24 }}>HC</td>
                      <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:32, borderLeft:`1px solid ${D.border}` }}>VS Par</td>
                      <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:40, borderLeft:`1px solid ${D.border}` }}>VS Par-HC</td>
                    </tr>
                    <tr>
                      <td style={{ padding:"3px 6px", fontSize:10, color:D.textDim, position:"sticky", left:0, background:D.card, borderBottom:`1px solid ${D.border}` }}>PAR</td>
                      {(pars||[]).map((p,i) => <td key={i} style={{ padding:"3px 2px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}` }}>{p}</td>)}
                      <td style={{ padding:"3px 4px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}>{parTotal}</td>
                      <td style={{ borderBottom:`1px solid ${D.border}` }}></td>
                      <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                      <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                    </tr>
                  </thead>
                  <tbody>
                    {tablaData.map(({ pl, pi, rowScores, total, vsPar, vsParHC }, pos) => (
                      <tr key={pl.id} style={{ borderBottom:`1px solid ${D.border}`, background:pos===0&&vsParHC!==null?D.goldDim+"55":"transparent" }}>
                        <td style={{ padding:"6px 6px", position:"sticky", left:0, background:pos===0&&vsParHC!==null?D.goldDim+"55":D.card, zIndex:1 }}>
                          <div style={{ display:"flex", alignItems:"center", gap:5 }}>
                            <span style={{ fontSize:10, fontWeight:700, color:pos===0?D.gold:D.textSub, minWidth:12 }}>{pos+1}</span>
                            <Avatar name={String(pl.name||'')} id={pl.id} size={20} />
                            <span style={{ fontSize:11, fontWeight:600, whiteSpace:"nowrap" }}>{pl.name}</span>
                          </div>
                        </td>
                        {(pars||[]).map((par, hi) => {
                          const s = rowScores[hi];
                          const isCurrent = hi === (hole||0);
                          return (
                            <td key={hi} style={{ textAlign:"center", padding:"3px 1px", background:isCurrent?D.goldDim+"55":"transparent" }}>
                              <ScoreCell s={s??null} par={par} size={22} isSalida={!!ronda.hoyoSalida&&hi===(ronda.hoyoSalida||1)-1} />
                            </td>
                          );
                        })}
                        <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:12, borderLeft:`1px solid ${D.border}` }}>{total??'—'}</td>
                        <td style={{ textAlign:"center", padding:"5px 3px", fontSize:11, color:D.textSub }}>{hcEf(pl.hc, svNHoles)}</td>
                        <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:12, color:vsColor(vsPar), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsPar)}</td>
                        <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:900, fontSize:12, color:vsColor(vsParHC), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsParHC)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <ScoreLegend />
              </div>
            );
          })()}
        </Card>

        {liveMoney && (
          <Card>
            <SLabel>💰 ¿Cómo va el dinero? <span style={{ fontSize:10, color:D.textDim, fontWeight:400 }}>(estimado)</span></SLabel>
            {liveMoney.map((p, pos) => (
              <div key={p.name} style={{ padding:"9px 0", borderBottom:pos<liveMoney.length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ display:"flex", justifyContent:"space-between", marginBottom:3 }}>
                  <div style={{ fontSize:13, fontWeight:700 }}>{p.name}</div>
                  <div style={{ fontSize:14, fontWeight:900, color:p.total>=0?D.success:D.danger }}>{p.total>=0?`+$${p.total}`:`-$${Math.abs(p.total)}`}</div>
                </div>
                <div style={{ fontSize:10, color:D.textSub }}>Score {"$"+String(p.scoreMoney)} · Marcas {"$"+String(p.marcasMoney)} ({p.marcasPts}pts{p.marcasVentaja>0?` incl. ⭐×${p.marcasVentaja}`:""}) · Tarj {"$"+String(p.tarjetasMoney)} ({p.tarjetasCount})</div>
              </div>
            ))}
            <div style={{ fontSize:10, color:D.textDim, textAlign:"center", marginTop:6 }}>Los hoyos sin jugar se calculan como par</div>
          </Card>
        )}

        {marcas && (() => {
          const fullScDisp = players.map((_,i)=>pars.map((par,h)=>{const v=toArr(scores[i])[h];return(v===null||v===undefined)?par:v;}));
          const marcasDispReconciled = reconciliarMarcasBirdieEagle(marcas, fullScDisp, pars);
          const eventos = calcMarcasResumen(players, marcasDispReconciled);
          const otorgadas = calcMarcasOtorgadas(eventos);
          const marcaValEf = marcaVal ?? 10;
          const nActEf = Math.max(nActivosMarcas(players), 1);
          return eventos.length > 0 ? (
            <Card>
              <SLabel>⭐ Resumen de marcas</SLabel>
              {otorgadas.length > 0 && (
                <div style={{ marginBottom:10, padding:"8px 10px", background:D.bg, borderRadius:8, border:`1px solid ${D.border}` }}>
                  <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Marcas otorgadas</div>
                  {otorgadas.map((o,i) => (
                    <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0", borderBottom:i<otorgadas.length-1?`1px solid ${D.border}44`:"none" }}>
                      <div style={{ flex:1, fontSize:12, fontWeight:600 }}>{o.name}</div>
                      <div style={{ fontSize:11, color:D.textSub }}>{o.count} marca{o.count!==1?"s":""}</div>
                      <div style={{ fontSize:12, fontWeight:700, color:D.gold, minWidth:52, textAlign:"right" }}>+${(o.ptsTotal * marcaValEf * (nActEf-1)).toFixed(0)}</div>
                    </div>
                  ))}
                </div>
              )}
              {eventos.map((ev, i) => (
                <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"6px 0", borderBottom:i<eventos.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ fontSize:11, color:D.textDim, width:42 }}>{ev.hole>0?`Hoyo ${ev.hole}`:"HC"}</div>
                  <div style={{ flex:1, fontSize:12 }}>{ev.label}</div>
                  <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>{ev.playerName}</div>
                </div>
              ))}
            </Card>
          ) : null;
        })()}


        {tarjetas && (
          <Card>
            <SLabel>🃏 Tarjetas</SLabel>
            {TARJETAS.map((tj, idx) => {
              const owner = tarjetas[tj.key];
              return (
                <div key={tj.key} style={{ display:"flex", alignItems:"center", gap:8, padding:"6px 0", borderBottom:idx<TARJETAS.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ flex:1, fontSize:12 }}>{tj.label}</div>
                  {owner !== null && owner !== undefined
                    ? <div style={{ fontSize:12, fontWeight:700, color:D.danger }}>{players[owner]?.name||"—"}</div>
                    : <div style={{ fontSize:11, color:D.textDim }}>Sin dueño</div>
                  }
                </div>
              );
            })}
          </Card>
        )}
        <div style={{ textAlign:"center", fontSize:11, color:D.textDim, marginTop:8 }}>Vista de solo lectura · Actualización automática</div>
      </div>
    </div>
  );
}

// ════════════════════════════════════════════════════════════════
// SISTEMA RIC — Rating Integral de Competitividad
// Calcula el nivel competitivo de cada jugador (0–100)
// SIN modificar handicaps, scores, marcas, tarjetas ni historial.
// ════════════════════════════════════════════════════════════════

// Pesos base del RIC (configurables)
const RIC_PESOS_BASE = { hi: 0.45, whc: 0.25, score: 0.20, dom: 0.10 };

// Cuántas rondas/torneos considerar para Score y Dominancia
const RIC_N_RONDAS = 10;

/**
 * Extrae el índice del jugador dentro de una ronda del historial.
 * Busca primero por ID, luego por nombre.
 */
function ric_piInRonda(ronda, jugadorId, jugadorNombre) {
  const nombre = (jugadorNombre||"").trim().toLowerCase();
  const ids = ronda.playerIds || [];
  const names = (ronda.playerNames||[]).map(n=>(n||"").trim().toLowerCase());
  let pi = -1;
  ids.forEach((id, i) => { if (String(id) === String(jugadorId) && pi === -1) pi = i; });
  if (pi === -1) names.forEach((n, i) => { if (n === nombre && pi === -1) pi = i; });
  return pi;
}

/**
 * Convierte un valor crudo al percentil dentro de un array de valores,
 * con orientación configurable (invertida = menor es mejor).
 * Resultado: 0–100.
 */
function ric_normalizar(valor, todos, invertir = false) {
  if (todos.length === 0 || valor == null) return 50;
  const sorted = [...todos].sort((a, b) => a - b);
  const mn = sorted[0], mx = sorted[sorted.length - 1];
  if (mx === mn) return 50;
  // Suavizado con percentil (robusto ante outliers)
  const p5 = sorted[Math.floor(sorted.length * 0.05)];
  const p95 = sorted[Math.floor(sorted.length * 0.95)];
  const lo = p5, hi = p95;
  const rng = hi > lo ? hi - lo : mx - mn;
  const norm = rng > 0 ? Math.max(0, Math.min(100, (valor - lo) / rng * 100)) : 50;
  return Math.round((invertir ? 100 - norm : norm) * 10) / 10;
}

/**
 * Calcula el RIC para UN jugador dado el historial completo.
 *
 * @param {Object} jugador          — entrada del directorio { id, name, hc, whs }
 * @param {Array}  historial        — rondas sencillas (de clubRef("historial"))
 * @param {Array}  historialTorneos — torneos finalizados (de clubRef("torneos"))
 * @param {Array}  todosDirPlayers  — todos los jugadores del directorio (para normalización)
 * @returns {Object} { ric, hiRaw, whcRaw, scoreRaw, domRaw, whcValido, confiabilidad, nRondas, nTorneos, pesos }
 */
function calcRIC(jugador, historial, historialTorneos, todosDirPlayers) {
  // ── 1. RECOPILAR EVENTOS DEL JUGADOR ──────────────────────────────────────
  // Un "evento" puede ser:
  //   tipo "ronda"  → ronda sencilla (no pertenece a ningún torneo)
  //   tipo "torneo" → torneo finalizado (el jugador participó en al menos 1 grupo)
  //
  // Para Score y Marcas: se usan rondas individuales (sencillas + las de torneos)
  // Para Economía y Victorias: solo el consolidado (rondas sencillas + resumen torneo)

  const jId   = jugador.id;
  const jNom  = (jugador.name||"").trim().toLowerCase();

  // IDs de torneos donde participó el jugador (para no contar rondas duplicadas)
  const torneoIdsJugador = new Set();
  const torneosJugador   = []; // { total, ganadorScore, fechaTs }

  historialTorneos.forEach(t => {
    const rg = t.resumenGlobal;
    if (!rg?.jugadores) return;
    const jEntry = rg.jugadores.find(j =>
      String(j.id) === String(jId) ||
      (j.name||"").trim().toLowerCase() === jNom
    );
    if (!jEntry) return;
    torneoIdsJugador.add(t.id);
    torneosJugador.push({
      total:        jEntry.total ?? 0,
      scoreMoney:   jEntry.scoreMoney ?? 0,
      ganador:      rg.ganador && (rg.ganador.trim().toLowerCase() === jNom || rg.ganador.includes(jugador.name)) ? 1 : 0,
      fechaTs:      t.resumenGlobal?.fechaTs || t.createdAt || 0,
    });
  });

  // Rondas sencillas (excluir las que pertenecen a torneos ya contados)
  // Nota: las rondas de torneo están en historialTorneos; el historial normal
  // solo debería contener rondas sencillas. Aun así verificamos por rondaId.
  const rondasSencillas = historial.filter(r => {
    if (r.torneoId && torneoIdsJugador.has(r.torneoId)) return false;
    const pi = ric_piInRonda(r, jId, jugador.name);
    return pi >= 0;
  });

  // Rondas individuales del jugador (sencillas + las de cada torneo para Score/Marcas)
  // Para estadísticas de golf (score, marcas, tarjetas):
  const rondasIndividuales = [];

  rondasSencillas.forEach(r => {
    const pi = ric_piInRonda(r, jId, jugador.name);
    if (pi < 0) return;
    const opts = r.playerOptsArr?.[pi];
    if (opts?.score === false) return;
    const scores = r.scoresPorHoyo?.[pi] || [];
    const bruto = scores.length > 0 ? scores.reduce((a,b)=>a+(b||0),0) : (r.jugadores?.[pi]?.bruto ?? null);
    if (!bruto || bruto <= 0) return;
    rondasIndividuales.push({ bruto, nHoles: r.nHoles || 9, fechaTs: r.fechaTs || 0, tipo: "sencilla" });
  });

  historialTorneos.forEach(t => {
    if (!t.grupos) return;
    Object.values(t.grupos).forEach(g => {
      const gPlayers = Array.isArray(g.players) ? g.players : Object.values(g.players||{});
      const pi = gPlayers.findIndex(p =>
        String(p.id) === String(jId) ||
        (p.name||"").trim().toLowerCase() === jNom
      );
      if (pi < 0) return;
      const opts = g.playerOptsArr?.[pi] || (gPlayers[pi]?.opts);
      if (opts?.score === false) return;
      const scores = Array.isArray(g.scores) ? g.scores : Object.values(g.scores||{});
      const rowRaw = scores[pi];
      const row = Array.isArray(rowRaw) ? rowRaw : Object.values(rowRaw||{});
      if (!row.length) return;
      const bruto = row.reduce((a,b)=>a+(b||0),0);
      if (!bruto || bruto <= 0) return;
      rondasIndividuales.push({ bruto, nHoles: t.nHoles || 9, fechaTs: t.resumenGlobal?.fechaTs || t.createdAt || 0, tipo: "torneo" });
    });
  });

  // Ordenar por fecha desc y tomar las últimas N para Score
  rondasIndividuales.sort((a,b) => b.fechaTs - a.fechaTs);
  const rondasScore = rondasIndividuales.slice(0, RIC_N_RONDAS);

  // Eventos competitivos para Dominancia (últimos N): sencillas + torneos consolidados
  const eventosEconomicos = [];
  rondasSencillas.forEach(r => {
    const pi = ric_piInRonda(r, jId, jugador.name);
    if (pi < 0) return;
    const j = r.jugadores?.[pi];
    if (!j) return;
    eventosEconomicos.push({
      total: j.total ?? 0,
      apuesta: r.apuesta || DEFAULT_APUESTA,
      nJugadores: (r.playerNames||[]).length || 1,
      ganador: r.ganador && (r.ganador.trim().toLowerCase().includes(jNom)) ? 1 : 0,
      fechaTs: r.fechaTs || 0,
    });
  });
  torneosJugador.forEach(t => {
    eventosEconomicos.push({ ...t, apuesta: 50, nJugadores: 4, fechaTs: t.fechaTs });
  });
  eventosEconomicos.sort((a,b) => b.fechaTs - a.fechaTs);
  const eventosDom = eventosEconomicos.slice(0, RIC_N_RONDAS);

  const nRondas  = rondasSencillas.length;
  const nTorneos = torneosJugador.length;
  const nEventos = nRondas + nTorneos;

  // ── 2. COMPONENTE HI (Handicap Interno) ───────────────────────────────────
  // hi.raw = hc del jugador (valor directo — se normaliza después inversamente)
  const hiRaw = jugador.hc ?? 0;

  // ── 3. COMPONENTE WHC (World Handicap) ────────────────────────────────────
  // whcRaw = HI calculado por whs_resumenJugador si está establecido, null si no
  let whcRaw    = null;
  let whcValido = false;
  try {
    const todasRondas = [
      ...historial.map(r => ({ ...r })),
      ...historialTorneos.flatMap(t =>
        t.grupos ? Object.entries(t.grupos).map(([,g]) => ({
          campo: t.campo, nHoles: t.nHoles, fechaTs: t.resumenGlobal?.fechaTs || t.createdAt || 0,
          fecha: t.resumenGlobal?.fecha || "",
          playerIds: (Array.isArray(g.players)?g.players:Object.values(g.players||{})).filter(x=>x!=null&&typeof x==="object").map(p=>p.id),
          playerNames: (Array.isArray(g.players)?g.players:Object.values(g.players||{})).filter(x=>x!=null&&typeof x==="object").map(p=>p.name),
          scoresPorHoyo: Array.isArray(g.scores)?g.scores:Object.values(g.scores||{}),
          jugadores: (Array.isArray(g.players)?g.players:Object.values(g.players||{})).filter(x=>x!=null&&typeof x==="object").map((p,i)=>{
            const sc = Array.isArray(g.scores)?g.scores[i]:Object.values(g.scores||{})[i];
            const row = Array.isArray(sc)?sc:Object.values(sc||{});
            return { name:p.name, bruto: row.reduce((a,b)=>a+(b||0),0) };
          }),
        })) : []
      ),
    ];
    const whsRes = whs_resumenJugador(jugador.name, todasRondas, jugador.id);
    if (whsRes?.hiEstablecido && whsRes.currentHI != null) {
      whcRaw    = whsRes.currentHI;
      whcValido = true;
    }
  } catch(e) { /* WHC no disponible */ }

  // ── 4. COMPONENTE SCORE ───────────────────────────────────────────────────
  // Normalizar scores de 9 y 18 hoyos comparando contra par estándar.
  // Usamos "diferencia vs par por hoyo" para hacer comparables distintos formatos.
  // La Huerta: par 9h = 31. Par estándar genérico: 36 (9h), 72 (18h).
  let scoreRaw = null;
  if (rondasScore.length > 0) {
    const diffs = rondasScore.map(r => {
      const parRef = r.nHoles <= 9 ? 36 : 72;
      return r.bruto - parRef; // positivo = sobre par (peor), negativo = bajo par (mejor)
    });
    scoreRaw = diffs.reduce((a,b)=>a+b,0) / diffs.length;
  }

  // ── 5. COMPONENTE DOMINANCIA (D) ──────────────────────────────────────────
  // D = 0.70 × EconNorm + 0.30 × VictoriasNorm
  let domRaw = null;
  if (eventosDom.length > 0) {
    // Desempeño económico neto normalizado por apuesta × jugadores (evitar distorsión)
    const econScores = eventosDOM_economico(eventosDom);
    const econMedia = econScores.reduce((a,b)=>a+b,0) / econScores.length;

    // Victorias (1 = ganó ese evento, 0 = no)
    const victorias = eventosDom.map(e => e.ganador || 0);
    const winRate = victorias.reduce((a,b)=>a+b,0) / victorias.length; // 0–1

    domRaw = { econMedia, winRate, n: eventosDom.length };
  }

  // ── 6. CONFIABILIDAD ──────────────────────────────────────────────────────
  let confiabilidad;
  if (nEventos >= 8)      confiabilidad = "alta";
  else if (nEventos >= 3) confiabilidad = "media";
  else                    confiabilidad = "baja";

  return {
    jugadorId: jId,
    hiRaw, whcRaw, scoreRaw, domRaw,
    whcValido, confiabilidad,
    nRondas, nTorneos,
    rondasScore: rondasScore.length,
  };
}

/** Calcula el score económico normalizado por apuesta de cada evento */
function eventosDOM_economico(eventos) {
  return eventos.map(e => {
    const ref = (e.apuesta || DEFAULT_APUESTA) * (e.nJugadores || 1);
    if (ref <= 0) return 0;
    return e.total / ref; // ratio normalizado por tamaño de apuesta
  });
}

/**
 * Convierte los valores crudos de un grupo de jugadores a ratings 0–100
 * y calcula el RIC final con redistribución de pesos cuando WHC no está disponible.
 *
 * @param {Array} ricCrudos — array de resultados de calcRIC()
 * @returns {Array} — cada elemento tiene { jugadorId, ric, components, pesos, confiabilidad }
 */
function normalizarRICs(ricCrudos) {
  if (!ricCrudos.length) return [];

  // Extraer arrays para normalización grupal
  const hiArr    = ricCrudos.map(r => r.hiRaw    ?? 0);
  const whcArr   = ricCrudos.filter(r => r.whcValido).map(r => r.whcRaw);
  const scoreArr = ricCrudos.filter(r => r.scoreRaw != null).map(r => r.scoreRaw);

  // Dominancia: combinar econ y win rate usando los valores absolutos del grupo
  const domEconArr = ricCrudos.map(r => r.domRaw?.econMedia ?? 0);
  const domWinArr  = ricCrudos.map(r => r.domRaw?.winRate   ?? 0);

  return ricCrudos.map(r => {
    // HI: mayor HC = peor jugador → invertir
    const hiNorm    = ric_normalizar(r.hiRaw ?? 0, hiArr, true);

    // WHC: mayor WHC = peor jugador → invertir (solo si válido)
    const whcNorm   = r.whcValido && whcArr.length > 1
      ? ric_normalizar(r.whcRaw, whcArr, true)
      : null;

    // Score: mayor promedio = peor → invertir
    const scoreNorm = r.scoreRaw != null && scoreArr.length > 1
      ? ric_normalizar(r.scoreRaw, scoreArr, true)
      : (r.scoreRaw != null ? 50 : null);

    // Dominancia compuesta
    const econNorm  = ric_normalizar(r.domRaw?.econMedia ?? 0, domEconArr, false);
    const winNorm   = ric_normalizar(r.domRaw?.winRate   ?? 0, domWinArr,  false);
    const domNorm   = r.domRaw != null
      ? Math.round((0.70 * econNorm + 0.30 * winNorm) * 10) / 10
      : null;

    // Redistribución proporcional de pesos
    const pesos = { ...RIC_PESOS_BASE };
    const componentes = { hi: hiNorm, whc: whcNorm, score: scoreNorm, dom: domNorm };
    const activos = Object.entries(pesos).filter(([k]) => componentes[k] != null);
    const sumPesos = activos.reduce((a,[,v])=>a+v, 0);
    const pesosFinales = {};
    activos.forEach(([k,v]) => { pesosFinales[k] = sumPesos > 0 ? v / sumPesos : 0; });

    // RIC final
    let ric = 0;
    activos.forEach(([k]) => { ric += componentes[k] * pesosFinales[k]; });
    ric = Math.round(ric * 10) / 10;

    return {
      jugadorId:     r.jugadorId,
      ric,
      hiNorm, whcNorm, scoreNorm, domNorm,
      pesos:         pesosFinales,
      whcValido:     r.whcValido,
      confiabilidad: r.confiabilidad,
      nRondas:       r.nRondas,
      nTorneos:      r.nTorneos,
      rondasScore:   r.rondasScore,
    };
  });
}

/**
 * Genera grupos equilibrados por RIC.
 * Evalúa N combinaciones aleatorias, retorna una de las mejores
 * (aleatoria entre las top K para mantener variedad).
 *
 * @param {Array}  jugadores      — jugadores con { id, name, hc, ... }
 * @param {number} nGrupos
 * @param {Object} ricMap         — { [id]: { ric } } resultado de normalizarRICs
 * @param {number} nIteraciones
 * @returns {Array}               — array de grupos (cada grupo = array de jugadores)
 */
function distribuirEnGruposRIC(jugadores, nGrupos, ricMap, nIteraciones = 800) {
  if (jugadores.length < nGrupos) return [];

  const getRIC = (p) => ricMap[p.id]?.ric ?? 50;

  // ── NUEVA ESTRATEGIA: ordenar por RIC + perturbación aleatoria controlada ──
  // Esto asegura que jugadores de RIC similar tiendan a quedar juntos,
  // con suficiente aleatoriedad para no obtener siempre la misma distribución.

  // Varianza interna total: Σ (RIC_i - avg_grupo)² para todos los jugadores
  // Este es el criterio a MINIMIZAR. Nada que ver con igualar promedios de grupos.
  const scoreDispersionInterna = (grupos) => {
    let total = 0;
    grupos.forEach(g => {
      if (g.length === 0) return;
      const avg = g.reduce((a, p) => a + getRIC(p), 0) / g.length;
      g.forEach(p => { total += (getRIC(p) - avg) ** 2; });
    });
    return total;
  };

  // Fisher-Yates
  const shuffle = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  const hacerGrupos = (shuffled) => {
    const base = Math.floor(shuffled.length / nGrupos);
    const extra = shuffled.length % nGrupos;
    const grupos = [];
    let idx = 0;
    for (let i = 0; i < nGrupos; i++) {
      const size = base + (i < extra ? 1 : 0);
      grupos.push(shuffled.slice(idx, idx + size));
      idx += size;
    }
    return grupos;
  };

  // ── ESTRATEGIA PRINCIPAL: Ordenar por RIC + jitter aleatorio ──
  // Al ordenar de mayor a menor RIC y asignar en bloques consecutivos,
  // los jugadores más similares terminan en el mismo grupo.
  // El jitter introduce aleatoriedad sin destruir la similitud.
  const hacerGruposOrdenados = (jitterFactor) => {
    // Ordenar por RIC con ruido gaussiano controlado por jitterFactor
    const conJitter = jugadores.map(p => ({
      p,
      ric: getRIC(p) + (Math.random() - 0.5) * 2 * jitterFactor,
    }));
    conJitter.sort((a, b) => b.ric - a.ric);
    return hacerGrupos(conJitter.map(x => x.p));
  };

  let mejores = [];
  const TOP_K = 12;

  // Fase 1: 600 iteraciones con jitter pequeño (±5 pts) — búsqueda de alta calidad
  for (let i = 0; i < 600; i++) {
    const grupos = hacerGruposOrdenados(5);
    const score  = scoreDispersionInterna(grupos);
    mejores.push({ grupos, score });
    if (mejores.length > TOP_K * 4) {
      mejores.sort((a, b) => a.score - b.score);
      mejores = mejores.slice(0, TOP_K);
    }
  }

  // Fase 2: 200 iteraciones con jitter mayor (±15 pts) — exploración para variedad
  for (let i = 0; i < 200; i++) {
    const grupos = hacerGruposOrdenados(15);
    const score  = scoreDispersionInterna(grupos);
    mejores.push({ grupos, score });
    if (mejores.length > TOP_K * 4) {
      mejores.sort((a, b) => a.score - b.score);
      mejores = mejores.slice(0, TOP_K);
    }
  }

  mejores.sort((a, b) => a.score - b.score);
  const best = mejores[0].score;

  // Umbral de tolerancia: aceptar soluciones dentro del 15% del óptimo
  // Esto garantiza variedad sin sacrificar calidad de similitud
  const tolerancia = best * 1.15 + 1; // +1 para evitar tolerancia=0 con score=0
  const candidatos = mejores.filter(m => m.score <= tolerancia);

  // Elegir aleatoriamente entre los candidatos aceptables
  const elegido = candidatos[Math.floor(Math.random() * candidatos.length)];
  return elegido.grupos;
}

// ─── TORNEO: CREAR ────────────────────────────────
function TorneoCrear({ onExit, onIniciarGrupo, appStyle, jugadorOrganizador }) {
  const [paso, setPaso] = useState(1); // 1=config, 2=grupos+jugadores, 3=compartir
  const [campo, setCampo] = useState("huerta");
  const [nHoles, setNHoles] = useState(9);
  const [conApuestas, setConApuestas] = useState(false); // toggle apuestas
  const [apuesta, setApuesta] = useState(50);
  const [marcaVal, setMarcaVal] = useState(10);
  const [tarjetaVal, setTarjetaVal] = useState(10);
  const [nombre, setNombre] = useState("");
  const [grupos, setGrupos] = useState([{nombre:"", id:null, players:[], hoyoSalida:1},{nombre:"", id:null, players:[], hoyoSalida:1}]);
  const [torneoId, setTorneoId] = useState(null);
  const [creando, setCreando] = useState(false);
  const [dir, setDir] = useState([]);
  const [gruposClub, setGruposClub] = useState([]); // grupos del club para filtrar por grupo
  const [grupoFiltroSel, setGrupoFiltroSel] = useState(null); // grupo seleccionado para filtrar jugadores
  const [grupoActivo, setGrupoActivo] = useState(0);
  // Grupos aleatorios / RIC
  const [modoGrupos, setModoGrupos] = useState("manual"); // "manual" | "aleatorio" | "marcas" | "ric"
  const [selAleatorio, setSelAleatorio] = useState(new Set()); // jugadores seleccionados (compartido aleatorio + RIC)
  const [nGruposAleatorio, setNGruposAleatorio] = useState(3);
  const [previewAleatorio, setPreviewAleatorio] = useState(null); // grupos aleatorios para preview
  const [previewRIC, setPreviewRIC] = useState(null);     // grupos RIC para preview
  const [ricMap, setRicMap] = useState({});               // { [id]: { ric, ... } }
  const [calculandoRIC, setCalculandoRIC] = useState(false);

  // Fisher-Yates shuffle — sorteo verdaderamente aleatorio
  const shuffleArray = (arr) => {
    const a = [...arr];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [a[i], a[j]] = [a[j], a[i]];
    }
    return a;
  };

  // Distribuir jugadores en grupos equilibrados
  const distribuirEnGrupos = (jugadores, nG) => {
    const shuffled = shuffleArray(jugadores);
    const base = Math.floor(shuffled.length / nG);
    const extra = shuffled.length % nG; // primeros 'extra' grupos tienen uno más
    const grupos = [];
    let idx = 0;
    for (let i = 0; i < nG; i++) {
      const size = base + (i < extra ? 1 : 0);
      grupos.push(shuffled.slice(idx, idx + size));
      idx += size;
    }
    return grupos;
  };

  const generarPreview = () => {
    const jugadores = dir.filter(p => selAleatorio.has(p.id));
    if (jugadores.length < nGruposAleatorio) return;
    const grupos = distribuirEnGrupos(jugadores, nGruposAleatorio);
    setPreviewAleatorio(grupos.map((ps, i) => ({
      nombre: `Grupo ${i+1}`, id: null,
      players: ps, hoyoSalida: i+1,
    })));
  };

  const confirmarAleatorio = () => {
    if (!previewAleatorio) return;
    setGrupos(previewAleatorio.map(g => ({ ...g })));
    setModoGrupos("manual");
    setPreviewAleatorio(null);
  };

  // ── Modo Marcas: aleatorio con ventajas de marcas por HC ──
  const generarPreviewMarcas = () => {
    const jugadores = dir.filter(p => selAleatorio.has(p.id));
    if (jugadores.length < nGruposAleatorio) return;
    const grupos = distribuirEnGrupos(jugadores, nGruposAleatorio);
    // Calcular marcas de ventaja para preview
    setPreviewAleatorio(grupos.map((ps, i) => ({
      nombre: `Grupo ${i+1}`, id: null,
      players: ps.map(p => ({ ...p, marcasVentaja: marcasVentajaPorHC(nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0)) })),
      hoyoSalida: i+1,
      esModoMarcas: true,
    })));
  };

  const confirmarMarcas = () => {
    if (!previewAleatorio) return;
    // Al confirmar, guardar la ventaja de marcas en cada jugador del grupo
    setGrupos(previewAleatorio.map(g => ({
      ...g,
      players: g.players.map(p => ({ ...p, marcasVentaja: marcasVentajaPorHC(nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0)) })),
    })));
    setModoGrupos("manual");
    setPreviewAleatorio(null);
  };

  // ── Lógica RIC ──
  const calcularRIC = async () => {
    setCalculandoRIC(true);
    try {
      const [histSnap, tornSnap] = await Promise.all([
        get(clubRef("historial")),
        get(clubRef("torneos")),
      ]);
      const historial = histSnap.exists()
        ? Object.entries(histSnap.val()).map(([k,v]) => ({ ...v, rondaId: k }))
        : [];
      const historialTorneos = tornSnap.exists()
        ? Object.entries(tornSnap.val())
            .filter(([,v]) => v.status === "finalizado")
            .map(([k,v]) => ({ ...v, id: k }))
        : [];

      const jugadores = dir.filter(p => selAleatorio.has(p.id));
      const crudos = jugadores.map(j => calcRIC(j, historial, historialTorneos, dir));
      const normalizados = normalizarRICs(crudos);
      const mapa = {};
      normalizados.forEach(r => { mapa[r.jugadorId] = r; });
      setRicMap(mapa);

      // Generar grupos balanceados
      const gruposGen = distribuirEnGruposRIC(jugadores, nGruposAleatorio, mapa);
      setPreviewRIC(gruposGen.map((ps, i) => ({
        nombre: `Grupo ${i+1}`, id: null,
        players: ps, hoyoSalida: i + 1,
      })));
    } catch(e) {
      alert("Error calculando RIC: " + e.message);
    }
    setCalculandoRIC(false);
  };

  const resortearRIC = () => {
    if (!Object.keys(ricMap).length) { calcularRIC(); return; }
    const jugadores = dir.filter(p => selAleatorio.has(p.id));
    const gruposGen = distribuirEnGruposRIC(jugadores, nGruposAleatorio, ricMap);
    setPreviewRIC(gruposGen.map((ps, i) => ({
      nombre: `Grupo ${i+1}`, id: null,
      players: ps, hoyoSalida: i + 1,
    })));
  };

  const confirmarRIC = () => {
    if (!previewRIC) return;
    setGrupos(previewRIC.map(g => ({ ...g })));
    setModoGrupos("manual");
    setPreviewRIC(null);
  };

  const confiabilidadColor = (c) => c === "alta" ? D.success : c === "media" ? D.gold : D.textSub;
  const confiabilidadLabel = (c) => c === "alta" ? "Alta" : c === "media" ? "Media" : "Baja";

  const ricGrupoStats = (grupo) => {
    const vals = grupo.players.map(p => ricMap[p.id]?.ric ?? 50);
    const avg = vals.reduce((a,b)=>a+b,0) / vals.length;
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const spread = max - min;
    const variance = vals.reduce((a,v) => a + (v - avg) ** 2, 0) / vals.length;
    const stdDev = Math.sqrt(variance);
    return {
      avg: Math.round(avg * 10) / 10,
      min, max,
      spread: Math.round(spread * 10) / 10,
      stdDev: Math.round(stdDev * 10) / 10,
    };
  };

  useEffect(() => {
    onValue(clubRef("directorio"), snap => {
      if (snap.exists()) setDir(snap.val().players || []);
    }, { onlyOnce: true });
  }, []);

  // Si viene de pantalla jugador, cargar grupos donde ese jugador es miembro
  useEffect(() => {
    if (!jugadorOrganizador) return;
    get(clubRef("grupos")).then(snap => {
      if (!snap.exists()) return;
      const todos = Object.entries(snap.val()).map(([k,v]) => ({ ...v, _key:k }));
      const orgIdNum = parseInt(String(jugadorOrganizador.id).replace(/\D/g,""), 10);
      const misGrupos = todos.filter(g => {
        if (!g.miembros) return false;
        if (g.creadorId === jugadorOrganizador.id) return true;
        return Object.keys(g.miembros).some(k => {
          const kNum = parseInt(String(k).replace(/\D/g,""), 10);
          return String(k) === String(jugadorOrganizador.id) || kNum === orgIdNum;
        });
      });
      setGruposClub(misGrupos);
      if (misGrupos.length === 1) setGrupoFiltroSel(misGrupos[0]);
    }).catch(() => {});
  }, [jugadorOrganizador]);

  // Guardar torneoId en localStorage cuando lleguemos al paso 3
  useEffect(() => {
    if (paso === 3 && torneoId) {
      const td = { torneoId, nombre: nombre.trim() || "Torneo", campo, nHoles, apuesta: conApuestas?apuesta:0, marcaVal: conApuestas?marcaVal:0, tarjetaVal: conApuestas?tarjetaVal:0 };
      try { localStorage.setItem("h19-torneo-admin", JSON.stringify(td)); } catch(e) {}
      // También guardarlo para que el jugador organizador lo vea en su home
      if (jugadorOrganizador) { try { localStorage.setItem("h19-jugador-torneo", JSON.stringify(td)); } catch(e) {} }
    }
  }, [paso, torneoId]);

  const addGrupo = () => setGrupos(g => [...g, {nombre:"", id:null, players:[], hoyoSalida:1}]);
  const removeGrupo = (i) => setGrupos(g => g.filter((_,idx)=>idx!==i));
  const setGrupoNombre = (i, val) => setGrupos(g => g.map((g2,idx) => idx===i ? {...g2, nombre:val} : g2));
  const setGrupoHoyoSalida = (i, val) => setGrupos(g => g.map((g2,idx) => idx===i ? {...g2, hoyoSalida:val} : g2));
  const togglePlayerInGrupo = (grupoIdx, player) => {
    setGrupos(g => g.map((g2, idx) => {
      if (idx !== grupoIdx) return g2;
      const exists = g2.players.find(p => p.id === player.id);
      return { ...g2, players: exists ? g2.players.filter(p=>p.id!==player.id) : [...g2.players, player] };
    }));
  };
  const playerEnGrupo = (player) => grupos.findIndex(g => g.players.find(p=>p.id===player.id));

  const crearTorneo = async () => {
    setCreando(true);
    const tid = "T-" + Math.random().toString(36).substring(2,8).toUpperCase();
    const gruposConId = grupos.map((g, i) => ({
      ...g,
      id: Math.random().toString(36).substring(2,8).toUpperCase(),
      nombre: g.nombre.trim() || `Grupo ${i+1}`,
    }));
    const data = {
      torneoId: tid,
      nombre: nombre.trim() || `Torneo ${new Date().toLocaleDateString('es-MX')}`,
      campo, nHoles,
      apuesta: conApuestas ? apuesta : 0,
      marcaVal: conApuestas ? marcaVal : 0,
      tarjetaVal: conApuestas ? tarjetaVal : 0,
      status: "en_juego", createdAt: Date.now(),
      gruposConfig: gruposConId,
      grupos: {}
    };
    await set(ref(db, `torneos/${tid}`), data);
    set(clubRef(`torneos/${tid}`), data).catch(() => {}); // dual-write para panel admin
    // Registrar código de grupo y pre-cargar jugadores asignados
    for (const g of gruposConId) {
      await set(ref(db, `codigosGrupo/${g.id}`), {
        torneoId: tid, grupoId: g.id, grupoNombre: g.nombre,
        players: g.players.map(p => ({ ...p, opts:{score:true,marcas:true,tarjetas:true} }))
      });
    }
    setGrupos(gruposConId);
    setTorneoId(tid);
    setCreando(false);
    setPaso(3);
  };

  const torneoData = { torneoId, nombre: nombre.trim() || `Torneo`, campo, nHoles, apuesta: conApuestas?apuesta:0, marcaVal: conApuestas?marcaVal:0, tarjetaVal: conApuestas?tarjetaVal:0 };

  // ── PASO 1: Configuración del torneo ──
  if (paso === 1) {
    const parTotal = (CAMPOS[campo].pares||[]).slice(0,nHoles).reduce((a,b)=>a+b,0);
    return (
      <div style={appStyle}>
        <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"16px 16px 12px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:20, fontWeight:900, color:D.gold }}>Nuevo Torneo</div>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
        <div style={{ padding:"12px" }}>
          <Card>
            <SLabel>Nombre del torneo</SLabel>
            <input value={nombre} onChange={e=>setNombre(e.target.value)} placeholder={`Torneo ${new Date().toLocaleDateString('es-MX')}`}
              style={{ width:"100%", padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14, boxSizing:"border-box" }} />
          </Card>
          <Card>
            <SLabel>Campo</SLabel>
            <CampoSelector campo={campo} setCampo={setCampo} nHoles={nHoles} setNHoles={setNHoles} />
          </Card>
          <Card>
            <SLabel>Hoyos</SLabel>
            <div style={{ display:"flex", gap:8 }}>
              {[9,18].map(h => {
                const pt = (CAMPOS[campo].pares||[]).slice(0,h).reduce((a,b)=>a+b,0);
                return <button key={h} onClick={() => setNHoles(h)} style={{ flex:1, padding:9, border:`1px solid ${nHoles===h?D.gold:D.border}`, borderRadius:10, background:nHoles===h?D.goldDim:"transparent", color:nHoles===h?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>{h} hoyos · Par {pt}</button>;
              })}
            </div>
          </Card>
          <Card>
            <SLabel>💰 Apuestas</SLabel>
            {/* Toggle Con/Sin apuestas */}
            <div style={{ display:"flex", gap:8, marginBottom:12 }}>
              {[["Sin apuestas", false, D.textSub], ["Con apuestas 💵", true, "#f39c12"]].map(([label, val, color]) => (
                <button key={String(val)} onClick={() => setConApuestas(val)}
                  style={{ flex:1, padding:"11px 8px", border:`2px solid ${conApuestas===val?color:D.border}`, borderRadius:12, background:conApuestas===val?`${color}22`:"transparent", color:conApuestas===val?color:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                  {conApuestas===val?"✓ ":""}{label}
                </button>
              ))}
            </div>
            {/* Montos — solo si hay apuestas */}
            {conApuestas && (
              <div style={{ borderTop:`1px solid ${D.border}`, paddingTop:10 }}>
                <div style={{ fontSize:11, color:D.textSub, marginBottom:8 }}>Iguales para todos los grupos</div>
                {[{label:"Score — por jugador",val:apuesta,set:setApuesta},{label:"Marcas — por punto",val:marcaVal,set:setMarcaVal},{label:"Tarjetas — por tarjeta",val:tarjetaVal,set:setTarjetaVal}].map(({label,val,set:setVal}) => (
                  <div key={label} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ flex:1, fontSize:13, color:D.textSub }}>{label}</div>
                    <button onClick={() => setVal(Math.max(0,val-10))} style={{ width:30,height:30,borderRadius:"50%",border:`1px solid ${D.border}`,background:"transparent",color:D.text,cursor:"pointer",fontSize:18 }}>-</button>
                    <div style={{ width:50, textAlign:"center", fontSize:15, fontWeight:700, color:D.gold }}>{"$"+String(val)}</div>
                    <button onClick={() => setVal(val+10)} style={{ width:30,height:30,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,cursor:"pointer",fontSize:18 }}>+</button>
                  </div>
                ))}
              </div>
            )}
          </Card>
          <Btn onClick={() => setPaso(2)}>Siguiente: Definir grupos</Btn>
        </div>
      </div>
    );
  }

  // ── PASO 2: Definir grupos y asignar jugadores ──
  if (paso === 2) {
    const grupoActualPlayers = grupos[grupoActivo]?.players || [];
    const totalJugadoresAsignados = [...new Set(grupos.flatMap(g => g.players.map(p=>p.id)))].length;
    // Si viene de pantalla jugador, filtrar directorio por el grupo seleccionado
    // Flexible ID match: group keys may be "3" while directorio ids are "H19-000003"
    const dirFiltrado = jugadorOrganizador && grupoFiltroSel
      ? (() => {
          const memberNums = new Set(
            Object.entries(grupoFiltroSel.miembros || {})
              .filter(([,m]) => m.estado === "activo" || m.estado == null)
              .map(([id]) => parseInt(String(id).replace(/\D/g,""), 10))
              .filter(n => !isNaN(n))
          );
          return dir.filter(p => {
            const pNum = parseInt(String(p.id||"").replace(/\D/g,""), 10);
            return !isNaN(pNum) && memberNums.has(pNum);
          });
        })()
      : dir;
    return (
      <div style={appStyle}>
        <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"14px 16px 12px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:20, fontWeight:900, color:D.gold }}>Grupos y jugadores</div>
          <button onClick={() => setPaso(1)} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Atrás</button>
        </div>
        <div style={{ padding:"12px" }}>
          {/* Selector de grupo del club (cuando viene de pantalla jugador) */}
          {jugadorOrganizador && gruposClub.length >= 1 && (
            <Card>
              <SLabel>¿Jugadores de qué grupo?</SLabel>
              <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                {gruposClub.map(g => (
                  <button key={g._key} onClick={() => setGrupoFiltroSel(g)}
                    style={{ padding:"10px 14px", border:`1px solid ${grupoFiltroSel?._key===g._key?D.gold:D.border}`, borderRadius:10, background:grupoFiltroSel?._key===g._key?`${D.gold}22`:"transparent", color:grupoFiltroSel?._key===g._key?D.gold:D.text, fontSize:13, fontWeight:700, cursor:"pointer", textAlign:"left" }}>
                    {g.nombre}
                    <span style={{ fontSize:11, color:D.textSub, fontWeight:400, marginLeft:8 }}>
                      ({Object.values(g.miembros||{}).filter(m=>m.estado==="activo").length} miembros activos)
                    </span>
                  </button>
                ))}
                <button onClick={() => setGrupoFiltroSel(null)}
                  style={{ padding:"8px 14px", border:`1px solid ${!grupoFiltroSel?D.gold:D.border}`, borderRadius:10, background:!grupoFiltroSel?`${D.gold}22`:"transparent", color:!grupoFiltroSel?D.gold:D.textSub, fontSize:12, cursor:"pointer", textAlign:"left" }}>
                  Todos los jugadores del club
                </button>
              </div>
            </Card>
          )}

          {/* Selector de modo */}
          <Card>
            <SLabel>Forma de crear grupos</SLabel>
            <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
              <div style={{ display:"flex", gap:8 }}>
                {[["manual","✋ Manual"],["aleatorio","🎲 Aleatorio"]].map(([k,l]) => (
                  <button key={k} onClick={() => { setModoGrupos(k); setPreviewAleatorio(null); }}
                    style={{ flex:1, padding:"10px", border:`1px solid ${modoGrupos===k?D.gold:D.border}`, borderRadius:10, background:modoGrupos===k?D.goldDim:"transparent", color:modoGrupos===k?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    {l}
                  </button>
                ))}
              </div>
              <button onClick={() => { setModoGrupos("marcas"); setPreviewAleatorio(null); }}
                style={{ width:"100%", padding:"11px", border:`2px solid ${modoGrupos==="marcas"?D.gold:D.border}`, borderRadius:10, background:modoGrupos==="marcas"?D.goldDim:"transparent", color:modoGrupos==="marcas"?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer", letterSpacing:0.3 }}>
                ⭐ Aleatorio con Ventaja Marcas
                <span style={{ marginLeft:6, fontSize:10, opacity:0.7, fontWeight:400 }}>1 marca por cada 3 HC</span>
              </button>
              <button onClick={() => { setModoGrupos("ric"); setPreviewAleatorio(null); }}
                style={{ width:"100%", padding:"11px", border:`2px solid ${modoGrupos==="ric"?D.gold:D.border}`, borderRadius:10, background:modoGrupos==="ric"?D.goldDim:"transparent", color:modoGrupos==="ric"?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer", letterSpacing:0.3 }}>
                🎯 Balanceada RIC
                <span style={{ marginLeft:6, fontSize:10, opacity:0.7, fontWeight:400 }}>Basada en historial</span>
              </button>
            </div>
          </Card>

          {/* ── MODO ALEATORIO ── */}
          {modoGrupos === "aleatorio" && (<>
            <Card>
              <SLabel>Seleccionar jugadores participantes</SLabel>
              <div style={{ fontSize:11, color:D.textSub, marginBottom:8 }}>
                {"Seleccionados: " + selAleatorio.size + " de " + dirFiltrado.length}
              </div>
              <div style={{ display:"flex", gap:6, marginBottom:8 }}>
                <button onClick={() => setSelAleatorio(new Set(dirFiltrado.map(p=>p.id)))}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, cursor:"pointer" }}>
                  Todos
                </button>
                <button onClick={() => setSelAleatorio(new Set())}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, cursor:"pointer" }}>
                  Ninguno
                </button>
              </div>
              <div style={{ maxHeight:240, overflowY:"auto" }}>
                {dirFiltrado.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p => {
                  const sel = selAleatorio.has(p.id);
                  return (
                    <div key={p.id} onClick={() => {
                      const s = new Set(selAleatorio);
                      sel ? s.delete(p.id) : s.add(p.id);
                      setSelAleatorio(s);
                      setPreviewAleatorio(null);
                    }} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:`1px solid ${D.border}`, cursor:"pointer" }}>
                      <div style={{ width:22, height:22, borderRadius:6, border:`2px solid ${sel?D.gold:D.border}`, background:sel?D.goldDim:"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, color:D.gold, fontWeight:700 }}>
                        {sel ? "✓" : ""}
                      </div>
                      <Avatar name={p.name} id={p.id} size={26} />
                      <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{p.name}</div>
                      <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc}</div>
                    </div>
                  );
                })}
              </div>
            </Card>

            {selAleatorio.size >= 2 && (
              <Card>
                <SLabel>Número de grupos</SLabel>
                {selAleatorio.size < nGruposAleatorio && (
                  <div style={{ padding:8, background:D.redBg, borderRadius:8, fontSize:11, color:D.danger, marginBottom:8 }}>
                    ⚠️ No hay suficientes jugadores ({selAleatorio.size}) para {nGruposAleatorio} grupos
                  </div>
                )}
                <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:12 }}>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.max(2,n-1)); setPreviewAleatorio(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:D.surface,color:D.text,fontSize:20,cursor:"pointer",fontWeight:700 }}>-</button>
                  <div style={{ flex:1, textAlign:"center" }}>
                    <div style={{ fontSize:36, fontWeight:900, color:D.gold }}>{nGruposAleatorio}</div>
                    <div style={{ fontSize:10, color:D.textSub }}>grupos</div>
                  </div>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.min(selAleatorio.size,n+1)); setPreviewAleatorio(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,fontSize:20,cursor:"pointer",fontWeight:700 }}>+</button>
                </div>
                {/* Vista previa de distribución */}
                <div style={{ background:D.surface, borderRadius:8, padding:"8px 12px", marginBottom:12, fontSize:11, color:D.textSub }}>
                  {selAleatorio.size + " jugadores → " + nGruposAleatorio + " grupos"}
                  {Array.from({length:nGruposAleatorio}).map((_,i) => {
                    const base = Math.floor(selAleatorio.size/nGruposAleatorio);
                    const extra = selAleatorio.size % nGruposAleatorio;
                    const size = base + (i < extra ? 1 : 0);
                    return <div key={i} style={{ color:D.text }}>{"Grupo "+(i+1)+" — "+size+" jugadores"}</div>;
                  })}
                </div>
                <div style={{ display:"flex", gap:8 }}>
                  <button onClick={generarPreview} disabled={selAleatorio.size < nGruposAleatorio}
                    style={{ flex:1, padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer", opacity:selAleatorio.size<nGruposAleatorio?0.5:1 }}>
                    🎲 Sortear grupos
                  </button>
                </div>
              </Card>
            )}

            {/* Preview del sorteo */}
            {previewAleatorio && (
              <Card style={{ border:`1px solid ${D.gold}44` }}>
                <SLabel>Vista previa del sorteo</SLabel>
                {previewAleatorio.map((g, i) => (
                  <div key={i} style={{ padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:12, fontWeight:700, color:D.gold, marginBottom:4 }}>
                      {g.nombre} — {g.players.length} jugadores
                    </div>
                    {g.players.map(p => (
                      <div key={p.id} style={{ fontSize:11, color:D.textSub, paddingLeft:8 }}>
                        {"• "+p.name+" (HC "+p.hc+")"}
                      </div>
                    ))}
                  </div>
                ))}
                <div style={{ display:"flex", gap:8, marginTop:10 }}>
                  <button onClick={generarPreview}
                    style={{ flex:1, padding:"10px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:12, cursor:"pointer" }}>
                    🔄 Volver a sortear
                  </button>
                  <button onClick={confirmarAleatorio}
                    style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:D.gold, color:"#000", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    ✓ Confirmar sorteo
                  </button>
                </div>
              </Card>
            )}
          </>)}

          {/* ── MODO MARCAS ── */}
          {modoGrupos === "marcas" && (<>
            <Card>
              <SLabel>⭐ Ventaja de Marcas por HC</SLabel>
              <div style={{ background:D.surface, borderRadius:8, padding:"10px 12px", marginBottom:10, fontSize:11, color:D.textSub }}>
                <div style={{ fontWeight:700, color:D.gold, marginBottom:6 }}>Tabla de ventajas:</div>
                {[[0,2,"— Sin ventaja"],[3,5,"⭐ 1 marca"],[6,8,"⭐⭐ 2 marcas"],[9,99,"⭐⭐⭐ 3 marcas"]].map(([min,max,label]) => (
                  <div key={min} style={{ display:"flex", justifyContent:"space-between", padding:"2px 0" }}>
                    <span>HC {min}{max<99?`–${max}`:"+"}:</span>
                    <span style={{ fontWeight:700, color:min===0?D.textDim:D.gold }}>{label}</span>
                  </div>
                ))}
              </div>
              <SLabel>Seleccionar jugadores participantes</SLabel>
              <div style={{ fontSize:11, color:D.textSub, marginBottom:8 }}>
                {"Seleccionados: " + selAleatorio.size + " de " + dirFiltrado.length}
              </div>
              <div style={{ display:"flex", gap:6, marginBottom:8 }}>
                <button onClick={() => setSelAleatorio(new Set(dirFiltrado.map(p=>p.id)))}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, cursor:"pointer" }}>Todos</button>
                <button onClick={() => setSelAleatorio(new Set())}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, cursor:"pointer" }}>Ninguno</button>
              </div>
              <div style={{ maxHeight:240, overflowY:"auto" }}>
                {dirFiltrado.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p => {
                  const sel = selAleatorio.has(p.id);
                  const mv = marcasVentajaPorHC(nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0));
                  return (
                    <div key={p.id} onClick={() => {
                      const s = new Set(selAleatorio);
                      sel ? s.delete(p.id) : s.add(p.id);
                      setSelAleatorio(s);
                      setPreviewAleatorio(null);
                    }} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:`1px solid ${D.border}`, cursor:"pointer" }}>
                      <div style={{ width:22, height:22, borderRadius:6, border:`2px solid ${sel?D.gold:D.border}`, background:sel?D.goldDim:"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, color:D.gold, fontWeight:700 }}>
                        {sel ? "✓" : ""}
                      </div>
                      <Avatar name={p.name} id={p.id} size={26} />
                      <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{p.name}</div>
                      <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc}</div>
                      <div style={{ fontSize:12, color:D.gold, fontWeight:700, minWidth:28, textAlign:"right" }}>
                        {mv > 0 ? "⭐".repeat(mv) : "—"}
                      </div>
                    </div>
                  );
                })}
              </div>
            </Card>

            {selAleatorio.size >= 2 && (
              <Card>
                <SLabel>Número de grupos</SLabel>
                {selAleatorio.size < nGruposAleatorio && (
                  <div style={{ padding:8, background:D.redBg, borderRadius:8, fontSize:11, color:D.danger, marginBottom:8 }}>
                    ⚠️ No hay suficientes jugadores ({selAleatorio.size}) para {nGruposAleatorio} grupos
                  </div>
                )}
                <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:12 }}>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.max(2,n-1)); setPreviewAleatorio(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:D.surface,color:D.text,fontSize:20,cursor:"pointer",fontWeight:700 }}>-</button>
                  <div style={{ flex:1, textAlign:"center" }}>
                    <div style={{ fontSize:36, fontWeight:900, color:D.gold }}>{nGruposAleatorio}</div>
                    <div style={{ fontSize:10, color:D.textSub }}>grupos</div>
                  </div>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.min(selAleatorio.size,n+1)); setPreviewAleatorio(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,fontSize:20,cursor:"pointer",fontWeight:700 }}>+</button>
                </div>
                <button onClick={generarPreviewMarcas} disabled={selAleatorio.size < nGruposAleatorio}
                  style={{ width:"100%", padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer", opacity:selAleatorio.size<nGruposAleatorio?0.5:1 }}>
                  🎲 Sortear con ventaja de marcas
                </button>
              </Card>
            )}

            {/* Preview modo marcas */}
            {previewAleatorio && previewAleatorio[0]?.esModoMarcas && (
              <Card style={{ border:`1px solid ${D.gold}44` }}>
                <SLabel>Vista previa — Ventajas de Marcas</SLabel>
                {previewAleatorio.map((g, i) => (
                  <div key={i} style={{ padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:12, fontWeight:700, color:D.gold, marginBottom:4 }}>
                      {g.nombre} — {g.players.length} jugadores
                    </div>
                    {g.players.map(p => {
                      const hcEfP = nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0);
                      const mv = marcasVentajaPorHC(hcEfP);
                      return (
                        <div key={p.id} style={{ display:"flex", justifyContent:"space-between", fontSize:11, color:D.textSub, padding:"3px 8px" }}>
                          <span>• {p.name} (HC {hcEfP}{nHoles<=9?` de ${p.hc}`:""})</span>
                          <span style={{ color:mv>0?D.gold:D.textDim, fontWeight:700 }}>{mv > 0 ? "⭐".repeat(mv) : "—"}</span>
                        </div>
                      );
                    })}
                  </div>
                ))}
                <div style={{ display:"flex", gap:8, marginTop:10 }}>
                  <button onClick={generarPreviewMarcas}
                    style={{ flex:1, padding:"10px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:12, cursor:"pointer" }}>
                    🔄 Volver a sortear
                  </button>
                  <button onClick={confirmarMarcas}
                    style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:D.gold, color:"#000", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    ✓ Confirmar sorteo
                  </button>
                </div>
              </Card>
            )}
          </>)}

          {/* ── MODO RIC ── */}
          {modoGrupos === "ric" && (<>
            <Card>
              <SLabel>Seleccionar jugadores participantes</SLabel>
              <div style={{ fontSize:11, color:D.textSub, marginBottom:8 }}>
                {"Seleccionados: " + selAleatorio.size + " de " + dirFiltrado.length}
              </div>
              <div style={{ display:"flex", gap:6, marginBottom:8 }}>
                <button onClick={() => { setSelAleatorio(new Set(dirFiltrado.map(p=>p.id))); setPreviewRIC(null); }}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, cursor:"pointer" }}>
                  Todos
                </button>
                <button onClick={() => { setSelAleatorio(new Set()); setPreviewRIC(null); }}
                  style={{ fontSize:11, padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, cursor:"pointer" }}>
                  Ninguno
                </button>
              </div>
              <div style={{ maxHeight:240, overflowY:"auto" }}>
                {dirFiltrado.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p => {
                  const sel = selAleatorio.has(p.id);
                  const rp = ricMap[p.id];
                  return (
                    <div key={p.id} onClick={() => {
                      const s = new Set(selAleatorio);
                      sel ? s.delete(p.id) : s.add(p.id);
                      setSelAleatorio(s);
                      setPreviewRIC(null);
                    }} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:`1px solid ${D.border}`, cursor:"pointer" }}>
                      <div style={{ width:22, height:22, borderRadius:6, border:`2px solid ${sel?D.gold:D.border}`, background:sel?D.goldDim:"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, color:D.gold, fontWeight:700 }}>
                        {sel ? "✓" : ""}
                      </div>
                      <Avatar name={p.name} id={p.id} size={26} />
                      <div style={{ flex:1 }}>
                        <div style={{ fontSize:13, fontWeight:600 }}>{p.name}</div>
                        {rp && (
                          <div style={{ fontSize:10, color:D.textSub }}>
                            RIC {rp.ric}
                            <span style={{ marginLeft:6, color:confiabilidadColor(rp.confiabilidad), fontWeight:600 }}>
                              ({confiabilidadLabel(rp.confiabilidad)})
                            </span>
                          </div>
                        )}
                      </div>
                      <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc}</div>
                    </div>
                  );
                })}
              </div>
            </Card>

            {selAleatorio.size >= 2 && (
              <Card>
                <SLabel>Número de grupos</SLabel>
                {selAleatorio.size < nGruposAleatorio && (
                  <div style={{ padding:8, background:D.redBg, borderRadius:8, fontSize:11, color:D.danger, marginBottom:8 }}>
                    ⚠️ No hay suficientes jugadores ({selAleatorio.size}) para {nGruposAleatorio} grupos
                  </div>
                )}
                <div style={{ display:"flex", alignItems:"center", gap:12, marginBottom:12 }}>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.max(2,n-1)); setPreviewRIC(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:D.surface,color:D.text,fontSize:20,cursor:"pointer",fontWeight:700 }}>-</button>
                  <div style={{ flex:1, textAlign:"center" }}>
                    <div style={{ fontSize:36, fontWeight:900, color:D.gold }}>{nGruposAleatorio}</div>
                    <div style={{ fontSize:10, color:D.textSub }}>grupos</div>
                  </div>
                  <button onClick={() => { setNGruposAleatorio(n=>Math.min(selAleatorio.size,n+1)); setPreviewRIC(null); }}
                    style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,fontSize:20,cursor:"pointer",fontWeight:700 }}>+</button>
                </div>
                {/* Info sobre RIC */}
                <div style={{ padding:"10px 12px", background:D.surface, borderRadius:10, marginBottom:12, fontSize:11, color:D.textSub, lineHeight:1.5 }}>
                  <div style={{ fontWeight:700, color:D.text, marginBottom:4 }}>¿Cómo funciona la distribución RIC?</div>
                  El sistema calcula el Rating Integral de Competitividad de cada jugador usando su historial (HC, WHC, scores, dominancia) y equilibra los grupos para minimizar la diferencia de nivel entre ellos.
                </div>
                <button onClick={calcularRIC} disabled={selAleatorio.size < nGruposAleatorio || calculandoRIC}
                  style={{ width:"100%", padding:"12px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer", opacity:selAleatorio.size<nGruposAleatorio||calculandoRIC?0.5:1 }}>
                  {calculandoRIC ? "⏳ Calculando RIC…" : "🎯 Calcular y balancear grupos"}
                </button>
              </Card>
            )}

            {/* Preview RIC */}
            {previewRIC && (
              <Card style={{ border:`1px solid ${D.gold}44` }}>
                <SLabel>Vista previa — Grupos por similitud RIC</SLabel>
                {(() => {
                  // Calidad = promedio de dispersión interna (stdDev) de todos los grupos
                  // Cuanto menor el stdDev promedio, más similares son los jugadores de cada grupo
                  const stats = previewRIC.map(g => ricGrupoStats(g));
                  const avgStdDev = stats.reduce((a,s)=>a+s.stdDev,0) / stats.length;
                  const similLabel = avgStdDev < 5 ? "Excelente" : avgStdDev < 12 ? "Bueno" : "Aceptable";
                  const similColor = avgStdDev < 5 ? D.success : avgStdDev < 12 ? D.gold : D.textSub;
                  return (
                    <div style={{ padding:"8px 10px", background:D.surface, borderRadius:8, marginBottom:12, fontSize:12 }}>
                      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                        <span style={{ color:D.textSub }}>Similitud interna:</span>
                        <span style={{ fontWeight:700, color:similColor }}>{similLabel} · σ {avgStdDev.toFixed(1)} pts</span>
                      </div>
                      <div style={{ fontSize:10, color:D.textDim, marginTop:3 }}>
                        σ = dispersión interna por grupo (menor = jugadores más parejos)
                      </div>
                    </div>
                  );
                })()}
                {previewRIC.map((g, i) => {
                  const { avg, min, max, spread, stdDev } = ricGrupoStats(g);
                  const similColor = stdDev < 5 ? D.success : stdDev < 12 ? D.gold : D.textSub;
                  // Ordenar jugadores de mayor a menor RIC dentro del grupo
                  const playersOrdenados = [...g.players].sort((a,b) => (ricMap[b.id]?.ric??50) - (ricMap[a.id]?.ric??50));
                  return (
                    <div key={i} style={{ marginBottom:10, padding:"10px 12px", background:D.bg, borderRadius:12, border:`1px solid ${D.border}` }}>
                      {/* Header del grupo */}
                      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:8 }}>
                        <div>
                          <div style={{ fontSize:13, fontWeight:800, color:D.gold }}>{g.nombre}</div>
                          <div style={{ fontSize:10, color:D.textSub, marginTop:1 }}>
                            {g.players.length} jugadores · prom. RIC {avg}
                          </div>
                        </div>
                        <div style={{ textAlign:"right" }}>
                          <div style={{ fontSize:10, fontWeight:700, color:similColor }}>σ {stdDev}</div>
                          <div style={{ fontSize:9, color:D.textDim }}>min {min} · max {max}</div>
                          <div style={{ fontSize:9, color:D.textDim }}>Δ {spread} pts</div>
                        </div>
                      </div>
                      {/* Lista de jugadores ordenada de mayor a menor RIC */}
                      {playersOrdenados.map((p, pi) => {
                        const rp = ricMap[p.id];
                        const confColor = confiabilidadColor(rp?.confiabilidad);
                        const confLbl   = confiabilidadLabel(rp?.confiabilidad);
                        return (
                          <div key={p.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"5px 0", borderTop: pi>0?`1px solid ${D.border}`:"none" }}>
                            <Avatar name={p.name} id={p.id} size={22} />
                            <div style={{ flex:1 }}>
                              <div style={{ fontSize:12, fontWeight:600, color:D.text }}>{p.name}</div>
                              <div style={{ fontSize:10, color:D.textSub }}>HC {p.hc}</div>
                            </div>
                            {rp ? (
                              <div style={{ textAlign:"right" }}>
                                <div style={{ fontSize:13, fontWeight:800, color:D.text }}>RIC {rp.ric}</div>
                                <div style={{ fontSize:9, color:confColor }}>
                                  {confLbl}{!rp.whcValido ? " · Prov." : ""}
                                </div>
                              </div>
                            ) : (
                              <div style={{ fontSize:10, color:D.textSub }}>—</div>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
                <div style={{ display:"flex", gap:8, marginTop:4 }}>
                  <button onClick={resortearRIC}
                    style={{ flex:1, padding:"10px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:12, cursor:"pointer" }}>
                    🔄 Volver a balancear
                  </button>
                  <button onClick={confirmarRIC}
                    style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:D.gold, color:"#000", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    ✓ Confirmar grupos
                  </button>
                </div>
              </Card>
            )}
          </>)}

          {/* ── MODO MANUAL ── */}
          {modoGrupos === "manual" && (<>
          {/* Tabs de grupos */}
          <div style={{ display:"flex", gap:6, marginBottom:12, overflowX:"auto" }}>
            {grupos.map((g, i) => (
              <button key={i} onClick={() => setGrupoActivo(i)} style={{ padding:"8px 12px", border:`1px solid ${grupoActivo===i?D.gold:D.border}`, borderRadius:10, background:grupoActivo===i?D.goldDim:"transparent", color:grupoActivo===i?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap" }}>
                {g.nombre || `Grupo ${i+1}`} ({g.players.length})
              </button>
            ))}
            <button onClick={addGrupo} style={{ padding:"8px 10px", border:`1px dashed ${D.gold}`, borderRadius:10, background:"transparent", color:D.gold, fontSize:12, fontWeight:600, cursor:"pointer" }}>+ Grupo</button>
          </div>

          {/* Nombre del grupo activo */}
          <Card>
            <SLabel>Nombre del grupo {grupoActivo+1}</SLabel>
            <div style={{ display:"flex", gap:8, alignItems:"center" }}>
              <input value={grupos[grupoActivo]?.nombre||""} onChange={e=>setGrupoNombre(grupoActivo,e.target.value)} placeholder={`Grupo ${grupoActivo+1} — Ej: Salida 8am`}
                style={{ flex:1, padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14 }} />
              {grupos.length > 2 && <button onClick={() => { removeGrupo(grupoActivo); setGrupoActivo(Math.max(0,grupoActivo-1)); }} style={{ padding:"8px 10px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:12, cursor:"pointer" }}>Eliminar</button>}
            </div>
          </Card>

          <Card>
            <SLabel>Hoyo de salida</SLabel>
            <div style={{ display:"flex", alignItems:"center", gap:12 }}>
              <button onClick={() => setGrupoHoyoSalida(grupoActivo, Math.max(1, (grupos[grupoActivo]?.hoyoSalida||1)-1))}
                style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:D.surface,color:D.text,fontSize:20,cursor:"pointer",fontWeight:700 }}>-</button>
              <div style={{ flex:1,textAlign:"center" }}>
                <div style={{ fontSize:36,fontWeight:900,color:D.gold }}>{grupos[grupoActivo]?.hoyoSalida||1}</div>
                <div style={{ fontSize:10,color:D.textSub }}>hoyo de salida (orden ciclico)</div>
              </div>
              <button onClick={() => setGrupoHoyoSalida(grupoActivo, Math.min(nHoles, (grupos[grupoActivo]?.hoyoSalida||1)+1))}
                style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,fontSize:20,cursor:"pointer",fontWeight:700 }}>+</button>
            </div>
          </Card>

          {/* Asignar jugadores */}
          <Card>
            <SLabel>Jugadores del grupo {grupoActivo+1} ({grupoActualPlayers.length} seleccionados)</SLabel>
            {jugadorOrganizador && !grupoFiltroSel && gruposClub.length > 0 && (
              <div style={{ fontSize:12, color:D.gold, marginBottom:8 }}>⬆ Selecciona un grupo para filtrar jugadores</div>
            )}
            {dirFiltrado.length === 0 && <div style={{ textAlign:"center", color:D.textSub, padding:12, fontSize:13 }}>No hay jugadores en el directorio</div>}
            {dirFiltrado.slice().sort((a,b)=>a.name.localeCompare(b.name)).map((p, idx) => {
              const enEsteGrupo = grupoActualPlayers.find(pl=>pl.id===p.id);
              const enOtroGrupoIdx = playerEnGrupo(p);
              const enOtroGrupo = enOtroGrupoIdx !== -1 && enOtroGrupoIdx !== grupoActivo;
              return (
                <div key={p.id} onClick={() => !enOtroGrupo && togglePlayerInGrupo(grupoActivo, p)}
                  style={{ display:"flex", alignItems:"center", gap:10, padding:"9px 0", borderBottom:idx<dirFiltrado.length-1?`1px solid ${D.border}`:"none", cursor:enOtroGrupo?"default":"pointer", opacity:enOtroGrupo?0.4:1 }}>
                  <div style={{ width:22, height:22, borderRadius:6, border:`2px solid ${enEsteGrupo?D.gold:D.border}`, background:enEsteGrupo?D.goldDim:"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, color:D.gold, flexShrink:0 }}>
                    {enEsteGrupo?"✓":""}
                  </div>
                  <Avatar name={p.name} id={p.id} size={30} />
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:600 }}>{p.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>HC {hcEf(p.hc, nHoles)}</div>
                  </div>
                  {enOtroGrupo && <div style={{ fontSize:10, color:D.textDim }}>En {grupos[enOtroGrupoIdx]?.nombre||`Grupo ${enOtroGrupoIdx+1}`}</div>}
                </div>
              );
            })}
          </Card>

          <Btn onClick={crearTorneo} disabled={creando || grupos.some(g=>g.players.length < 2)}>
            {creando ? "Creando..." : grupos.some(g=>g.players.length < 2) ? "Cada grupo necesita al menos 2 jugadores" : `🏆 Crear torneo con ${grupos.length} grupos`}
          </Btn>
          </>)}

          {/* Botón crear torneo siempre visible cuando hay grupos válidos */}
          {modoGrupos === "aleatorio" && grupos.length >= 2 && !grupos.some(g=>g.players.length < 2) && (
            <Btn onClick={crearTorneo} disabled={creando}>
              {creando ? "Creando..." : `🏆 Crear torneo con ${grupos.length} grupos`}
            </Btn>
          )}
        </div>
      </div>
    );
  }

  // ── PASO 3: Compartir códigos por grupo ──
  if (paso === 3) {
    const torneoUrl = `${window.location.origin}${window.location.pathname}?torneo=${torneoId}`;
    return (
      <div style={appStyle}>
        <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"16px 16px 12px", textAlign:"center" }}>
          <div style={{ fontSize:22, fontWeight:900, color:D.gold }}>🏆 ¡Torneo creado!</div>
          <div style={{ fontSize:13, color:D.textSub, marginTop:2 }}>{nombre || "Torneo"}</div>
          <div style={{ fontSize:11, color:D.textDim, marginTop:2 }}>Código: <span style={{ color:D.gold, fontWeight:700 }}>{torneoId}</span></div>
        </div>
        <div style={{ padding:"12px" }}>

          {/* PANEL DEL ADMIN GENERAL */}
          <Card style={{ border:`2px solid ${D.gold}` }}>
            <SLabel>🎖️ Tu panel de Admin General</SLabel>
            <div style={{ fontSize:12, color:D.textSub, marginBottom:10 }}>Guarda este link para ver y controlar todo el torneo:</div>
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={() => {
                const msg = `🏆 H19 — ${nombre||"Torneo"} (Admin General)\nVer torneo completo: ${torneoUrl}`;
                if (navigator.clipboard) navigator.clipboard.writeText(torneoUrl);
                window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank");
              }} style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:"#25D366", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                💬 Guardar link del torneo
              </button>
              <button onClick={() => {
                window.open(torneoUrl, "_blank");
              }} style={{ flex:1, padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                👁️ Ver torneo ahora
              </button>
            </div>
          </Card>

          {/* Códigos por grupo */}
          <div style={{ fontSize:12, color:D.textSub, margin:"8px 0", textAlign:"center" }}>
            Envía a cada admin el código de su grupo:
          </div>
          {grupos.map((g, i) => (
            <Card key={i}>
              <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:6 }}>
                <SLabel style={{ marginBottom:0 }}>Grupo {i+1}: {g.nombre}</SLabel>
                <div style={{ fontSize:11, color:D.textSub }}>{g.players?.length||0} jugadores</div>
              </div>
              <div style={{ fontSize:28, fontWeight:900, letterSpacing:4, color:D.gold, textAlign:"center", padding:"8px 0" }}>{g.id}</div>
              <div style={{ display:"flex", gap:8 }}>
                <button onClick={() => {
                  const playersStr = (g.players||[]).map(p=>`- ${p.name} (HC ${p.hc})`).join('\n');
                  const msg = `🏌️ H19 Golf — *${nombre||"Torneo"}*\n*Tu grupo: ${g.nombre}*\nJugadores:\n${playersStr}\n\n*Código para ingresar: ${g.id}*\nAbre la app: ${window.location.origin}\n-> "Entrar con código de grupo"\nVer torneo en vivo: ${torneoUrl}`;
                  window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank");
                }} style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:"#25D366", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  💬 WhatsApp al admin
                </button>
                <button onClick={() => {
                  if (navigator.clipboard) navigator.clipboard.writeText(g.id);
                }} style={{ flex:1, padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  📋 Copiar código
                </button>
              </div>
            </Card>
          ))}

          <Btn onClick={() => onIniciarGrupo({ ...torneoData, grupoId: grupos[0].id, grupoNombre: grupos[0].nombre })}>
            🏌️ Iniciar mi grupo ({grupos[0]?.nombre}) ->
          </Btn>
          <Btn outline onClick={() => onExit(torneoData)} style={{ marginTop:8 }}>Volver al inicio</Btn>
        </div>
      </div>
    );
  }
}

// ─── TORNEO: UNIRSE ────────────────────────────────
function TorneoUnirse({ onExit, appStyle }) {
  const [codigo, setCodigo] = useState("");
  const [torneoConfig, setTorneoConfig] = useState(null);
  const [error, setError] = useState("");
  const [buscando, setBuscando] = useState(false);

  const buscar = async () => {
    if (!codigo.trim()) return;
    setBuscando(true); setError("");
    const gid = codigo.trim().toUpperCase();
    try {
      const grupoSnap = await get(ref(db, `codigosGrupo/${gid}`));
      if (!grupoSnap.exists()) {
        setBuscando(false);
        setError("Código no encontrado. Verifica con el organizador.");
        return;
      }
      const { torneoId, grupoId, grupoNombre, players, status: grupoStatus } = grupoSnap.val();
      // Bloquear acceso si el grupo ya finalizó
      if (grupoStatus === "finalizado") {
        setBuscando(false);
        setError("Este grupo ya terminó su ronda. El acceso está bloqueado. Contacta al administrador general del torneo.");
        return;
      }
      const torneoSnap = await get(ref(db, `torneos/${torneoId}`));
      if (!torneoSnap.exists()) { setBuscando(false); setError("Error al cargar el torneo."); return; }
      const t = torneoSnap.val();

      // Verificar si ya existe una ronda activa para este grupo en Firebase
      const grupoActivoSnap = await get(ref(db, `torneos/${torneoId}/grupos/${grupoId}`));
      let playersPreasignados = players || [];
      let rondaActiva = null;
      if (grupoActivoSnap.exists()) {
        const gData = grupoActivoSnap.val();
        if (gData.status === "en_juego" && gData.players && gData.scores) {
          // Hay una ronda en curso — la retomamos
          rondaActiva = gData;
          playersPreasignados = Array.isArray(gData.players)
            ? gData.players
            : Object.values(gData.players);
        }
      }

      setBuscando(false);
      // Obtener hoyoSalida del grupoConfig
      const grupoConfig = t.gruposConfig
        ? (Array.isArray(t.gruposConfig) ? t.gruposConfig : Object.values(t.gruposConfig)).find(g => g.id === grupoId)
        : null;
      const hoyoSalida = grupoConfig?.hoyoSalida || 1;
      setTorneoConfig({
        torneoId, grupoId, grupoNombre,
        campo: t.campo, nHoles: t.nHoles,
        apuesta: t.apuesta, marcaVal: t.marcaVal, tarjetaVal: t.tarjetaVal,
        nombre: t.nombre,
        playersPreasignados,
        hoyoSalida,
        rondaActiva,
      });
    } catch(e) {
      setBuscando(false);
      setError("Error de conexión. Intenta de nuevo.");
    }
  };

  if (torneoConfig) {
    return <AdminApp onExit={onExit} torneoConfig={torneoConfig} />;
  }

  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
      <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
      <div style={{ fontSize:14, color:D.textSub, marginBottom:4, textAlign:"center", fontWeight:700 }}>Admin de Grupo</div>
      <div style={{ fontSize:12, color:D.textSub, marginBottom:8, textAlign:"center" }}>Ingresa el código que te envió el organizador</div>
      <input value={codigo} onChange={e=>setCodigo(e.target.value.toUpperCase())} placeholder="Código de grupo"
        style={{ width:"100%", padding:14, border:`1px solid ${error?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:20, textAlign:"center", letterSpacing:4, fontWeight:700 }} />
      {error && <div style={{ color:D.danger, fontSize:13, textAlign:"center" }}>{error}</div>}
      <Btn onClick={buscar} disabled={buscando}>{buscando?"Buscando...":"🔗 Entrar a mi grupo"}</Btn>
      <button onClick={onExit} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
    </div>
  );
}

// ─── CERRAR TORNEO ────────────────────────────────
function CerrarTorneoPanel({ torneoId, torneo, grupos, allPlayers, ranked, pars, onCerrado }) {
  const [hcUpdates, setHcUpdates] = useState(null);
  const [guardando, setGuardando] = useState(false);
  const [cerrado, setCerrado] = useState(false);

  useEffect(() => {
    // Calcular ajuste de HC: usar el ganador global (menor vsParHC)
    // y el segundo lugar si aplica regla 10+
    const conScore = ranked.filter(p => p.vsParHC !== null);
    if (conScore.length === 0) return;

    // Para calcular HC necesitamos los scores completos
    // Usamos fullScores aproximados (reemplazando null con par)
    const playersGlobal = allPlayers.filter(p => p != null).map(p => ({
      ...p, id: p.id || p.name, hc: p.hc ?? 0,
      opts: p.opts || {score:true,marcas:true,tarjetas:true}
    }));
    const scoresGlobal = allPlayers.filter(p => p != null).map(p => pars.map((par,h) => {
      const v = p.scores?.[h];
      return (v===null||v===undefined) ? par : v;
    }));

    const r = calcMoney(playersGlobal, scoresGlobal, torneo.apuesta||50, 0, torneo.nHoles||18);
    // Solo contar jugadores que participan en score para la regla 10+
    const conScoreIdxGlobal = playersGlobal.map((p,i) => p.opts?.score !== false ? i : -1).filter(i=>i>=0);
    const playsScoreCount = conScoreIdxGlobal.length;
    // CRÍTICO: remapear índices si (del array completo) al subconjunto filtrado
    const remapSi = (siArr) => siArr.map(origIdx => conScoreIdxGlobal.indexOf(origIdx)).filter(i=>i>=0);
    const siParaHC = (playsScoreCount >= 10 && r.fi.length === 1) ? remapSi(r.si) : [];
    // Solo calcular HC para jugadores con score
    const hc = calcHC(playersGlobal.filter(p => p.opts?.score !== false),
                      scoresGlobal.filter((_,i) => playersGlobal[i].opts?.score !== false),
                      siParaHC, torneo.nHoles||18);
    setHcUpdates(hc);
  }, []);

  const guardarYCerrar = async (guardarHC) => {
    setGuardando(true);
    try {
      await set(ref(db, `torneos/${torneoId}/status`), "finalizado");

      const fecha = new Date();
      const fechaStr = `${fecha.getDate().toString().padStart(2,'0')}/${(fecha.getMonth()+1).toString().padStart(2,'0')}`;

      // ── Construir datos globales de todos los jugadores ──
      // Usamos el prop allPlayers (ya tiene opts correctos de Firebase + scores)
      // y añadimos fullScores (reemplazando null con par) para el cálculo.
      const allPlayersCalc = allPlayers.filter(p => p != null).map(p => {
        const fullScores = pars.map((par, h) => {
          const v = p.scores?.[h];
          return (v === null || v === undefined) ? par : v;
        });
        return { ...p, hc: p.hc ?? 0, fullScores };
      });
      // Alias para compatibilidad con el código que sigue
      const allPlayersLocal = allPlayersCalc;

      // Score global entre todos
      const scoresGlobal = allPlayersLocal.map(p => p.fullScores);
      const rGlobal = calcMoney(allPlayersLocal, scoresGlobal, torneo.apuesta||50, 0, torneo.nHoles||18);

      // Peor score global (solo entre jugadores que apuestan)
      const tv = torneo.tarjetaVal||10;
      const conScoreIdx = allPlayersLocal.map((p,i) => p.opts?.score !== false ? i : -1).filter(i=>i>=0);
      const netsGlobal = allPlayersLocal.map((p,i) => scoresGlobal[i].reduce((a,b)=>a+b,0) - hcEf(p.hc, torneo.nHoles||18));
      const netsConScore = conScoreIdx.map(i => netsGlobal[i]);
      const peorNeto = netsConScore.length > 0 ? Math.max(...netsConScore) : null;
      const peoresIdx = peorNeto !== null ? conScoreIdx.filter(i=>netsGlobal[i]===peorNeto) : [];
      const peorMoneyArr = allPlayersLocal.map((p,i) => {
        if (p.opts?.score === false) return 0; // sin apuesta: no participa en peor score
        if (peoresIdx.includes(i)) return -((conScoreIdx.length-peoresIdx.length)*tv/peoresIdx.length);
        return tv;
      });

      // Marcas y tarjetas por grupo: usamos allPlayersLocal para respetar opts correctos
      const TARJETAS_SIN_PS = TARJETAS.filter(t=>t.key!=="peorscore");
      const marcasMoneyArr = new Array(allPlayersLocal.length).fill(0);
      const tarjetasMoneyArr = new Array(allPlayersLocal.length).fill(0);
      let offset = 0;
      grupos.forEach(([gid,g]) => {
        // Tomar jugadores desde allPlayersLocal para preservar opts reales
        // CRÍTICO: contar solo jugadores no-null para alinear con allPlayersLocal (que ya tiene nulls filtrados)
        const gPlCount = (Array.isArray(g.players)?g.players:Object.values(g.players||{})).filter(x=>x!=null&&typeof x==="object").length;
        const gPs = allPlayersLocal.slice(offset, offset + gPlCount);
        const gScRawClose = Array.isArray(g.scores)?g.scores:Object.values(g.scores||{});
        const gFullScoresClose = gPs.map((_,li)=>pars.map((par,h)=>{const v=gScRawClose[li]?.[h];return(v===null||v===undefined)?par:v;}));
        const gMarcasRawClose = g.marcas?(Array.isArray(g.marcas)?g.marcas:Object.values(g.marcas)).map(h=>h?({...h,multi:Array.isArray(h.multi)?h.multi:Object.values(h.multi||{})}):h):[];
        const gMarcas = reconciliarMarcasBirdieEagle(gMarcasRawClose, gFullScoresClose, pars);
        const gTarjetas = g.tarjetas||null;
        // Calcular siempre: marcasVentaja valen aunque no haya marcas de hoyos
        {
          const mm = calcMarcasMoney(gPs, gMarcas, torneo.marcaVal||10);
          gPs.forEach((_,pi)=>{ marcasMoneyArr[offset+pi]=mm[pi]; });
        }
        if (gTarjetas) {
          const tarjetasSinPS = {...gTarjetas, peorscore:null};
          const count = gPs.map((_,i)=>{
            let c=0; TARJETAS_SIN_PS.forEach(t=>{ const o=tarjetasSinPS[t.key];
              c+=Array.isArray(o)?o.includes(i)?1/o.length:0:o===i?1:0; }); return c;
          });
          const tm = gPs.map((_,i)=>{
            let b=0; gPs.forEach((_,j)=>{ if(i!==j){b-=count[i]*tv;b+=count[j]*tv;} }); return Math.round(b);
          });
          gPs.forEach((_,pi)=>{ tarjetasMoneyArr[offset+pi]=tm[pi]; });
        }
        offset += gPs.length;
      });

      // Clasificación global final
      const jugadoresGlobal = allPlayersLocal.map((p,i) => {
        const noScore = p.opts?.score === false;
        const sm = noScore ? 0 : (rGlobal.money[i] ?? 0);
        const mm = noScore ? 0 : (marcasMoneyArr[i] ?? 0);
        const tm = noScore ? 0 : ((tarjetasMoneyArr[i] ?? 0) + (peorMoneyArr[i] ?? 0));
        return {
          name: p.name, hc: p.hc,
          grupoNombre: p.grupoNombre,
          bruto: scoresGlobal[i].reduce((a,b)=>a+b,0),
          neto: noScore ? null : (rGlobal.nets[i] ?? null),
          scoreMoney: sm,
          marcasMoney: mm,
          tarjetasMoney: tm,
          total: sm + mm + tm,
        };
      }).sort((a,b) => {
        // Jugadores sin score van al final
        if (a.neto === null && b.neto === null) return 0;
        if (a.neto === null) return 1;
        if (b.neto === null) return -1;
        return a.neto - b.neto;
      });

      const ganadorGlobal = jugadoresGlobal.find(j => j.neto !== null) || jugadoresGlobal[0];

      // Guardar resumen global en el torneo
      await set(ref(db, `torneos/${torneoId}/resumenGlobal`), {
        jugadores: jugadoresGlobal,
        ganador: ganadorGlobal?.name,
        netGanador: ganadorGlobal?.neto,
        fechaTs: Date.now(), fecha: fechaStr,
        pars, campo: torneo.campo, nHoles: torneo.nHoles,
        apuesta: torneo.apuesta, marcaVal: torneo.marcaVal, tarjetaVal: torneo.tarjetaVal,
      });

      // Guardar desglose por grupo (tarjeta hoyo×hoyo, marcas, tarjetas)
      let grpOffset = 0;
      for (const [gid, g] of grupos) {
        try {
          const rawGPsAll = (Array.isArray(g.players)?g.players:Object.values(g.players||{}));
          const rawGPs = rawGPsAll.filter(x=>x!=null&&typeof x==="object");
          // Usar los jugadores de allPlayersLocal para preservar opts correctos
          const gPsLocal = allPlayersLocal.slice(grpOffset, grpOffset + rawGPs.length);
          const gScRaw = Array.isArray(g.scores)?g.scores:Object.values(g.scores||{});
          const gMarcasRawFinal = g.marcas?(Array.isArray(g.marcas)?g.marcas:Object.values(g.marcas)).map(h=>h?({...h,multi:Array.isArray(h.multi)?h.multi:Object.values(h.multi||{})}):h):null;
          // CRÍTICO: usar índice original de Firebase para scores (antes de filtrar nulls)
          const rawGPsOrigIdx = rawGPsAll.map((p,i) => (p!=null&&typeof p==="object") ? i : -1).filter(i=>i>=0);
          const gFullScores = gPsLocal.map((_,li)=>{ const origIdx = rawGPsOrigIdx[li]; const r=Array.isArray(gScRaw[origIdx])?gScRaw[origIdx]:Object.values(gScRaw[origIdx]||{}); return pars.map((par,h)=>{const v=r[h];return(v===null||v===undefined)?par:v;}); });
          // Reconciliar birdies/eagles: el score final manda sobre lo que se grabó en marcas
          const gMarcas = reconciliarMarcasBirdieEagle(gMarcasRawFinal, gFullScores, pars);
          const ganRes = calcMoney(gPsLocal, gFullScores, torneo.apuesta||50);
          await set(ref(db, `torneos/${torneoId}/grupos/${gid}/resumenFinal`), {
            ganador: ganRes.fi.map(i=>gPsLocal[i].name).join(" · "),
            pars, playerNames: gPsLocal.map(p=>p.name), playerIds: gPsLocal.map(p=>p.id??p.name),
            scoresPorHoyo: gFullScores,
            marcas: gMarcas, tarjetas: g.tarjetas||null,
          });
          grpOffset += rawGPs.length;
        } catch(e) { grpOffset += (Array.isArray(g.players)?g.players:Object.values(g.players||{})).filter(x=>x!=null&&typeof x==="object").length; }
      }

      if (guardarHC && hcUpdates) {
        const dirSnap = await get(clubRef("directorio"));
        if (dirSnap.exists()) {
          const dirData = dirSnap.val();
          const updatedPlayers = (dirData.players||[]).map(p => {
            // Buscar por ID primero, fallback por nombre
            const upd = hcUpdates.find(u => (u.id != null && String(u.id) === String(p.id)) || u.name === p.name);
            return upd ? {...p,hc:upd.after} : p;
          });
          const updatedDir = {...dirData, players:updatedPlayers};
          // Fase 3: dual-write
          await set(clubRef("directorio"), updatedDir);
          await set(ref(db, "directorio"), updatedDir);
        }
      }

      // ── Dual-write torneo finalizado a clubes/club_h19/torneos (para historial) ──
      try {
        const torneoSnap = await get(ref(db, `torneos/${torneoId}`));
        if (torneoSnap.exists()) {
          await set(clubRef(`torneos/${torneoId}`), torneoSnap.val());
        }
      } catch(e) {}

      setCerrado(true);
      setTimeout(() => onCerrado(), 2000);
    } catch(e) {
      setGuardando(false);
      alert("Error al cerrar torneo: " + e.message);
    }
  };

  if (cerrado) return (
    <div style={{ background:"#E8F5E9", border:`2px solid ${D.success}`, borderRadius:12, padding:"20px", marginBottom:12, textAlign:"center" }}>
      <div style={{ fontSize:32, marginBottom:8 }}>✅</div>
      <div style={{ fontSize:16, fontWeight:700, color:D.success }}>¡Torneo cerrado!</div>
      <div style={{ fontSize:12, color:D.textSub, marginTop:4 }}>Regresando al inicio...</div>
    </div>
  );

  return (
    <div style={{ background:"#E8F5E9", border:`2px solid ${D.success}`, borderRadius:12, padding:"16px", marginBottom:12 }}>
      <div style={{ fontSize:15, fontWeight:700, color:D.success, marginBottom:4, textAlign:"center" }}>✅ Todos los grupos han finalizado</div>
      <div style={{ fontSize:12, color:D.textSub, marginBottom:12, textAlign:"center" }}>Como admin general, elige cómo cerrar el torneo:</div>

      {/* Ajuste de HC */}
      {hcUpdates && hcUpdates.some(u => u.delta !== 0) && (
        <Card style={{ marginBottom:10 }}>
          <SLabel>📈 Ajuste de Handicaps</SLabel>
          {hcUpdates.filter(u => u.delta !== 0).map((u, i) => {
            const up = u.delta > 0, dn = u.delta < 0;
            return (
              <div key={u.name} style={{ display:"flex", alignItems:"center", gap:8, padding:"7px 0", borderBottom:i<hcUpdates.filter(x=>x.delta!==0).length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{u.name}</div>
                <div style={{ fontSize:11, color:D.textSub }}>HC {u.before}</div>
                <div style={{ fontSize:12, padding:"3px 10px", borderRadius:10, fontWeight:700,
                  background:up?D.redBg:D.greenBg, color:up?D.danger:D.success,
                  border:`1px solid ${up?D.danger+"44":D.success+"44"}` }}>
                  {up?`+${u.delta} -> HC ${u.after}`:`${u.delta} -> HC ${u.after}`}
                </div>
              </div>
            );
          })}
        </Card>
      )}

      <div style={{ display:"flex", gap:8, flexDirection:"column" }}>
        <button onClick={() => guardarYCerrar(true)} disabled={guardando}
          style={{ width:"100%", padding:"12px", border:"none", borderRadius:10, background:D.success, color:"#fff", fontSize:14, fontWeight:700, cursor:"pointer" }}>
          {guardando ? "Guardando..." : "✅ Cerrar torneo y guardar handicaps"}
        </button>
        <button onClick={() => guardarYCerrar(false)} disabled={guardando}
          style={{ width:"100%", padding:"12px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, fontWeight:600, cursor:"pointer" }}>
          Cerrar torneo sin guardar handicaps
        </button>
      </div>
    </div>
  );
}

// ─── TORNEO: SPECTATOR ────────────────────────────────
// ─── ERROR BOUNDARY ────────────────────────────────
class ErrorBoundary extends React.Component {
  constructor(props) { super(props); this.state = { error: null, info: null }; }
  static getDerivedStateFromError(e) { return { error: e }; }
  componentDidCatch(e, info) { console.error("ErrorBoundary:", e, info); this.setState({ info }); }
  render() {
    if (this.state.error) {
      const msg = this.state.error.message || String(this.state.error);
      const stack = this.state.error.stack || "";
      const compStack = this.state.info?.componentStack || "";
      const fullText = `ERROR: ${msg}\n\nSTACK:\n${stack}\n\nCOMPONENT STACK:\n${compStack}`;
      return (
        <div style={{ padding:20, textAlign:"center" }}>
          <div style={{ fontSize:28, marginBottom:8 }}>⚠️</div>
          <div style={{ color:"#C62828", fontWeight:700, marginBottom:8, fontSize:15 }}>Error en la aplicación</div>
          <div style={{ fontSize:12, color:"#C62828", background:"#fff0f0", padding:10, borderRadius:8, textAlign:"left", wordBreak:"break-all", marginBottom:8, border:"1px solid #ffcccc" }}>
            {msg}
          </div>
          <div style={{ fontSize:10, color:"#555", background:"#f5f5f5", padding:10, borderRadius:8, textAlign:"left", wordBreak:"break-all", marginBottom:12, maxHeight:180, overflowY:"auto", fontFamily:"monospace", whiteSpace:"pre-wrap" }}>
            {stack.split("\n").slice(0,8).join("\n")}
          </div>
          <div style={{ display:"flex", gap:8, justifyContent:"center" }}>
            <button onClick={() => { try { navigator.clipboard.writeText(fullText); } catch(e){} }} style={{ padding:"8px 14px", background:"#555", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontSize:12 }}>
              📋 Copiar error
            </button>
            <button onClick={() => window.location.reload()} style={{ padding:"8px 14px", background:"#1A5C24", color:"#fff", border:"none", borderRadius:8, cursor:"pointer", fontWeight:700, fontSize:12 }}>
              🔄 Recargar
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function TorneoSpectator({ torneoId, appStyle, isAdmin = false, canClose = false, onExit }) {
  const [torneo, setTorneo] = useState(null);
  const [loading, setLoading] = useState(true);
  const [showSplash, setShowSplash] = useState(true);
  const [splashPhase, setSplashPhase] = useState(0);
  const [marcandoFinalizado, setMarcandoFinalizado] = useState(null); // grupoId siendo marcado

  useEffect(() => {
    const unsub = onValue(ref(db, `torneos/${torneoId}`), snap => {
      setTorneo(snap.exists() ? snap.val() : null);
      setLoading(false);
    });
    return () => unsub();
  }, [torneoId]);

  useEffect(() => {
    setTimeout(() => setSplashPhase(1), 400);
    setTimeout(() => setSplashPhase(2), 1600);
    setTimeout(() => setShowSplash(false), 2200);
  }, []);

  // Marcar un grupo como finalizado manualmente (cuando admin edición lo dejó en en_juego)
  const marcarGrupoFinalizado = async (grupoId) => {
    setMarcandoFinalizado(grupoId);
    try {
      await set(ref(db, `torneos/${torneoId}/grupos/${grupoId}/status`), "finalizada");
      await set(ref(db, `torneos/${torneoId}/grupos/${grupoId}/updatedAt`), Date.now());
    } catch(e) {
      console.error("Error al marcar grupo finalizado:", e);
    } finally {
      setMarcandoFinalizado(null);
    }
  };

  if (showSplash) return <SplashScreen phase={splashPhase} appStyle={appStyle} />;

  if (loading) return (
    <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12 }}>
      <div style={{ fontSize:32 }}>⛳</div>
      <div style={{ color:D.gold, fontWeight:700 }}>Cargando torneo...</div>
    </div>
  );

  if (!torneo) return (
    <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12 }}>
      <div style={{ fontSize:32 }}>🏌️</div>
      <div style={{ color:D.textSub }}>Torneo no encontrado</div>
    </div>
  );

  // ── COMPUTAR DATOS ──
  const grupos = Object.entries(torneo.grupos || {});
  const campoConfig = CAMPOS[torneo.campo] || CAMPOS["huerta"] || { pares: Array(9).fill(3) };
  const nHolesSafe = torneo.nHoles || 9;
  const pars = (campoConfig.pares || Array(nHolesSafe).fill(3)).slice(0, nHolesSafe);
  const parTotal = pars.reduce((a,b)=>a+b,0);

  const allPlayers = grupos.flatMap(([gid, g]) => {
    if (!g || !g.players) return [];
    const gPlayersRaw = Array.isArray(g.players) ? g.players : Object.values(g.players||{});
    const gScoresRaw = Array.isArray(g.scores) ? g.scores : Object.values(g.scores||{});
    const grupoConfig = torneo.gruposConfig
      ? (Array.isArray(torneo.gruposConfig) ? torneo.gruposConfig : Object.values(torneo.gruposConfig)).find(gc => gc.id === gid)
      : null;
    const hoyoSalida = g.hoyoSalida || grupoConfig?.hoyoSalida || 1;
    // CRÍTICO: mantener índice original para que scores[i] corresponda a players[i]
    // No filtrar antes de mapear — filtrar después preservando el índice correcto de scores
    return gPlayersRaw
      .map((p, pi) => {
        // Saltar entradas null/undefined que pueden quedar en Firebase cuando se edita el grupo
        if (p == null || typeof p !== "object") return null;
        const rowRaw = gScoresRaw[pi]; // índice original = correcto
        const row = toArr(rowRaw);
        const scores = Array(nHolesSafe).fill(null).map((_, h) => row[h] ?? null);
        return { ...p, hc: p.hc ?? 0, grupoId:gid, grupoNombre: g.nombre || `Grupo ${gid.slice(-3)}`, scores, marcas: g.marcas, tarjetas: g.tarjetas, grupoStatus: g.status, hoyoSalida };
      })
      .filter(p => p != null);
  });

  const fmtVs = (v) => v === null ? "-" : v === 0 ? "E" : v > 0 ? `+${v}` : `${v}`;
  const vsColor = (v) => v === null ? D.textDim : v < 0 ? D.success : v > 0 ? D.danger : D.text;
  const fmtMoney = (n) => n >= 0 ? `+$${n}` : `-$${Math.abs(n)}`;
  const moneyColor = (n) => n > 0 ? D.success : n < 0 ? D.danger : D.textSub;

  const ranked = allPlayers.map(p => {
    const jugados = toArr(p.scores).filter(s => s !== null && s !== undefined);
    const bruto = jugados.length > 0 ? jugados.reduce((a,b)=>a+b,0) : null;
    // Solo sumar el par de los hoyos que realmente se jugaron (no null)
    const parJugados = p.scores.reduce((sum, s, i) => s!==null&&s!==undefined ? sum+(pars[i]||0) : sum, 0);
    const vsPar = bruto !== null ? bruto - parJugados : null;
    const vsParHC = vsPar !== null ? vsPar - hcEf(p.hc, nHolesSafe) : null;
    return { ...p, bruto, vsPar, vsParHC };
  }).sort((a,b) => {
    if (a.vsParHC===null && b.vsParHC===null) return 0;
    if (a.vsParHC===null) return 1;
    if (b.vsParHC===null) return -1;
    return a.vsParHC - b.vsParHC;
  });

  const todosAbandonos = [];
  grupos.forEach(([gid, g]) => {
    const abs = g.abandonos ? (Array.isArray(g.abandonos) ? g.abandonos : Object.values(g.abandonos)) : [];
    abs.forEach(a => todosAbandonos.push({ ...a, grupoId: gid }));
  });
  const extraPotAbandonos = todosAbandonos.filter(a=>a.conCastigo).reduce((a,c)=>a+c.scorePago,0);
  const totalTarjetaAbandonos = todosAbandonos.filter(a=>a.conCastigo).reduce((a,c)=>a+c.tarjetaPago,0);
  const gananciaXCastigoGlobal = allPlayers.length > 0 ? Math.round(totalTarjetaAbandonos / allPlayers.length) : 0;

  const playersForCalc = allPlayers.map(p => ({ ...p, opts: p.opts || {score:true,marcas:true,tarjetas:true} }));
  const fullScoresForCalc = allPlayers.map(p => pars.map((par,h) => {
    const v = p.scores[h];
    return (v===null||v===undefined) ? par : v;
  }));
  const moneyGlobal = allPlayers.length >= 2
    ? calcMoney(playersForCalc, fullScoresForCalc, torneo.apuesta || 50, extraPotAbandonos, nHolesSafe).money
    : allPlayers.map(() => 0);

  // peorscore y anaconda se excluyen del cálculo local: ambos pagan global (a todo el torneo)
  const TARJETAS_SIN_PEORSCORE = TARJETAS.filter(t => t.key !== "peorscore" && t.key !== "anaconda");
  const marcasMoneyMap = {};
  const tarjetasMoneyMap = {};
  grupos.forEach(([gid, g]) => {
    const gPlayers = (Array.isArray(g.players) ? g.players : Object.values(g.players||{})).filter(x => x != null && typeof x === "object").map(p=>({...p, hc: p.hc ?? 0, opts: p.opts || {score:true,marcas:true,tarjetas:true}}));
    const gScoresRawLive = Array.isArray(g.scores) ? g.scores : Object.values(g.scores||{});
    const gFullScoresLive = gPlayers.map((_,li) => pars.map((par,h) => { const v=gScoresRawLive[li]?.[h]; return (v===null||v===undefined)?par:v; }));
    const gMarcasRaw = g.marcas ? (Array.isArray(g.marcas) ? g.marcas : Object.values(g.marcas)).map(h=>h?({...h,multi:Array.isArray(h.multi)?h.multi:Object.values(h.multi||{})}):h) : [];
    const gMarcas = reconciliarMarcasBirdieEagle(gMarcasRaw, gFullScoresLive, pars);
    const gTarjetas = normalizeTarjetas(g.tarjetas);
    // Calcular siempre: marcasVentaja (en cada jugador) valen aunque no haya marcas de hoyos
    if (gPlayers.length > 0) {
      const mm = calcMarcasMoney(gPlayers, gMarcas, torneo.marcaVal || 10);
      gPlayers.forEach((p, pi) => { marcasMoneyMap[`${gid}-${pi}`] = mm[pi]; });
    }
    if (gPlayers.length > 0) {
      const tarjetasSinPeor = { ...gTarjetas, peorscore: null };
      const count = gPlayers.map((_, i) => {
        let c = 0;
        TARJETAS_SIN_PEORSCORE.forEach(t => {
          const owner = tarjetasSinPeor[t.key];
          if (Array.isArray(owner)) { if (owner.includes(i)) c += 1/owner.length; }
          else if (owner === i) c += 1;
        });
        return c;
      });
      const playsTarjetas = gPlayers.map(p => p.opts ? p.opts.tarjetas !== false : true);
      const tm = gPlayers.map((_, i) => {
        if (!playsTarjetas[i]) return 0;
        let b = 0;
        gPlayers.forEach((_, j) => {
          if (i !== j && playsTarjetas[j]) { b -= count[i]*(torneo.tarjetaVal||10); b += count[j]*(torneo.tarjetaVal||10); }
        });
        return Math.round(b);
      });
      gPlayers.forEach((p, pi) => { tarjetasMoneyMap[`${gid}-${pi}`] = tm[pi]; });
    }
  });

  const conScoreGlobal = ranked.filter(p => p.vsParHC !== null && p.opts?.score !== false);
  const peorVsParHCGlobal = conScoreGlobal.length > 0 ? Math.max(...conScoreGlobal.map(p => p.vsParHC)) : null;
  const peoresGlobal = peorVsParHCGlobal !== null ? conScoreGlobal.filter(p => p.vsParHC === peorVsParHCGlobal) : [];
  const totalJugadoresConScore = conScoreGlobal.length;
  const peorScoreMoneyGlobal = {};
  if (peoresGlobal.length > 0 && totalJugadoresConScore > peoresGlobal.length) {
    const tv = torneo.tarjetaVal || 10;
    peoresGlobal.forEach(peor => {
      const pagoTotal = (totalJugadoresConScore - peoresGlobal.length) * tv;
      peorScoreMoneyGlobal[`${peor.grupoId}-${peor.id}`] = -(pagoTotal / peoresGlobal.length);
    });
    conScoreGlobal.forEach(p => {
      const key = `${p.grupoId}-${p.id}`;
      if (!peorScoreMoneyGlobal[key]) peorScoreMoneyGlobal[key] = tv;
    });
  }

  // Anaconda global: cada grupo puede tener un jugador con >3 culebras que paga a TODOS del torneo
  const anacondaMoneyGlobal = {};
  {
    const tv = torneo.tarjetaVal || 10;
    // Jugadores que participan en tarjetas (opts.tarjetas !== false)
    const conTarjetas = allPlayers.filter(p => p.opts?.tarjetas !== false);
    const totalConTarjetas = conTarjetas.length;
    // Recolectar todos los jugadores con anaconda (de cualquier grupo)
    const anacondas = [];
    grupos.forEach(([gid, g]) => {
      const gPlayersRaw = (Array.isArray(g.players) ? g.players : Object.values(g.players||{})).filter(x => x != null && typeof x === "object");
      const gTarjetas = normalizeTarjetas(g.tarjetas);
      const owner = gTarjetas.anaconda;
      if (owner === null || owner === undefined) return;
      const ownerIdxs = Array.isArray(owner) ? owner : [owner];
      ownerIdxs.forEach(idx => {
        const p = gPlayersRaw[idx];
        if (p) anacondas.push({ grupoId: gid, id: p.id, idx });
      });
    });
    if (anacondas.length > 0) {
      const nAnacondas = anacondas.length;
      anacondas.forEach(a => {
        const pago = (totalConTarjetas - nAnacondas) * tv;
        anacondaMoneyGlobal[`${a.grupoId}-${a.id}`] = -pago;
      });
      conTarjetas.forEach(p => {
        const key = `${p.grupoId}-${p.id}`;
        if (!anacondaMoneyGlobal[key]) anacondaMoneyGlobal[key] = tv * anacondas.length;
      });
    }
  }

  const rankedWithMoney = ranked.map((p) => {
    const scoreM = moneyGlobal[allPlayers.findIndex(ap => ap.grupoId===p.grupoId && ap.id===p.id)] || 0;
    const grupoData = torneo.grupos?.[p.grupoId];
    const gPlayers = grupoData ? (Array.isArray(grupoData.players) ? grupoData.players : Object.values(grupoData.players||{})).filter(x => x != null && typeof x === "object") : [];
    const piInGrupo = gPlayers.findIndex(gp => gp.id === p.id);
    const marcasM = marcasMoneyMap[`${p.grupoId}-${piInGrupo}`] || 0;
    const tarjetasLocalesM = tarjetasMoneyMap[`${p.grupoId}-${piInGrupo}`] || 0;
    const peorM = peorScoreMoneyGlobal[`${p.grupoId}-${p.id}`] || 0;
    const anacondaM = anacondaMoneyGlobal[`${p.grupoId}-${p.id}`] || 0;
    const tarjetasM = tarjetasLocalesM + peorM + anacondaM;
    const castigoM = gananciaXCastigoGlobal;
    return { ...p, scoreM, marcasM, tarjetasM, castigoM, totalM: scoreM + marcasM + tarjetasM + castigoM };
  });

  return (
    <div style={appStyle}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"16px 16px 12px", textAlign:"center", position:"relative" }}>
        {onExit && <button onClick={onExit} style={{ position:"absolute", top:16, left:16, fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>← Salir</button>}
        <div style={{ fontSize:24, fontWeight:900, color:D.gold }}>H19 - Torneo</div>
        <div style={{ fontSize:13, color:D.textSub, marginTop:2 }}>{torneo.nombre}</div>
        <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>{CAMPOS[torneo.campo]?.nombre} · {nHolesSafe} hoyos · {grupos.length} grupos · {allPlayers.length} jugadores</div>
      </div>
      <div style={{ padding:"12px 12px 32px" }}>
        {/* Marcador global */}
        <Card>
          <SLabel>🏆 Clasificación general</SLabel>
          <div style={{ overflowX:"auto" }}>
            <table style={{ borderCollapse:"collapse", width:"100%", fontSize:11 }}>
              <thead>
                <tr>
                  <td style={{ padding:"6px 6px", fontWeight:700, color:D.gold, fontSize:10, position:"sticky", left:0, background:D.surface, borderBottom:`1px solid ${D.border}`, minWidth:80 }}>Jugador</td>
                  {pars.map((_,i) => {
                    const gruposConfig = torneo.gruposConfig
                      ? (Array.isArray(torneo.gruposConfig) ? torneo.gruposConfig : Object.values(torneo.gruposConfig))
                      : [];
                    const gruposQueArrancan = grupos.filter(([gid, g]) => {
                      const hs = g.hoyoSalida || gruposConfig.find(gc=>gc.id===gid)?.hoyoSalida || 1;
                      return hs - 1 === i;
                    });
                    const esSalida = gruposQueArrancan.length > 0;
                    return (
                      <td key={i} style={{ padding:"5px 2px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:22, fontSize:10 }}>
                        {i+1}
                      </td>
                    );
                  })}
                  <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:28, borderLeft:`1px solid ${D.border}` }}>TOT</td>
                  <td style={{ padding:"5px 3px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:22 }}>HC</td>
                  <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:32, borderLeft:`1px solid ${D.border}` }}>VS Par</td>
                  <td style={{ padding:"5px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:40, borderLeft:`1px solid ${D.border}` }}>VS Par-HC</td>
                </tr>
                <tr>
                  <td style={{ padding:"3px 6px", fontSize:10, color:D.textDim, position:"sticky", left:0, background:D.card, borderBottom:`1px solid ${D.border}` }}>PAR</td>
                  {pars.map((p,i) => <td key={i} style={{ padding:"3px 2px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}` }}>{p}</td>)}
                  <td style={{ padding:"3px 4px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}>{parTotal}</td>
                  <td style={{ borderBottom:`1px solid ${D.border}` }}></td>
                  <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                  <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                </tr>
              </thead>
              <tbody>
                {rankedWithMoney.map(({ name, id, hc, scores: sc, grupoNombre, bruto, vsPar, vsParHC, scoreM, marcasM, tarjetasM, totalM, hoyoSalida: pHoyoSalida }, pos) => (
                  <tr key={`${grupoNombre}-${name}`} style={{ borderBottom:`1px solid ${D.border}`, background:pos===0&&vsParHC!==null?D.goldDim+"55":"transparent" }}>
                    <td style={{ padding:"6px 6px", position:"sticky", left:0, background:pos===0&&vsParHC!==null?D.goldDim+"55":D.card, zIndex:1 }}>
                      <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                        <span style={{ fontSize:10, fontWeight:700, color:pos===0?D.gold:D.textSub, minWidth:12 }}>{pos+1}</span>
                        <Avatar name={String(name||'?')} id={id||pos} size={18} />
                        <div>
                          <div style={{ fontSize:11, fontWeight:600, whiteSpace:"nowrap" }}>{name}</div>
                          <div style={{ fontSize:9, color:D.textDim }}>{grupoNombre}</div>
                        </div>
                      </div>
                    </td>
                    {pars.map((par, hi) => {
                      const esSalida = hi === (pHoyoSalida || 1) - 1;
                      return (
                        <td key={hi} style={{ textAlign:"center", padding:"2px 1px", background:"transparent" }}>
                          <ScoreCell s={sc[hi]??null} par={par} size={20} isSalida={esSalida} />
                        </td>
                      );
                    })}
                    <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:11, borderLeft:`1px solid ${D.border}` }}>{bruto??'—'}</td>
                    <td style={{ textAlign:"center", padding:"5px 3px", fontSize:11, color:D.textSub }}>{hc}</td>
                    <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:11, color:vsColor(vsPar), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsPar)}</td>
                    <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:900, fontSize:12, color:vsColor(vsParHC), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsParHC)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <ScoreLegend />
          </div>
        </Card>

        {/* Anaconda global */}
        {Object.keys(anacondaMoneyGlobal).length > 0 && (() => {
          const anacondaPagadores = allPlayers.filter(p => (anacondaMoneyGlobal[`${p.grupoId}-${p.id}`] || 0) < 0);
          const tv = torneo.tarjetaVal || 10;
          const totalConTarjetas = allPlayers.filter(p => p.opts?.tarjetas !== false).length;
          return (
            <Card style={{ border:`1px solid #8A3A0A44` }}>
              <SLabel>🐊 Anaconda global {anacondaPagadores.length > 1 ? `(empate — ${anacondaPagadores.length} jugadores)` : ""}</SLabel>
              {anacondaPagadores.map((p, i) => (
                <div key={`${p.grupoId}-${p.id}`} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:i<anacondaPagadores.length-1?`1px solid ${D.border}`:"none" }}>
                  <Avatar name={String(p.name||'?')} id={p.id||0} size={32} />
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:14, fontWeight:700, color:"#8A3A0A" }}>{p.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>{p.grupoNombre} · 4+ putts en el hoyo</div>
                  </div>
                  <div style={{ fontSize:14, fontWeight:900, color:D.danger }}>
                    -${Math.abs(anacondaMoneyGlobal[`${p.grupoId}-${p.id}`])}
                  </div>
                </div>
              ))}
              <div style={{ fontSize:11, color:D.textSub, marginTop:6, textAlign:"center" }}>
                Paga ${(totalConTarjetas - anacondaPagadores.length) * tv / anacondaPagadores.length} a cada uno de los {totalConTarjetas - anacondaPagadores.length} jugadores restantes del torneo
              </div>
            </Card>
          );
        })()}

        {/* Peor score global */}
        {peoresGlobal.length > 0 && (
          <Card>
            <SLabel>🪣 MP General global {peoresGlobal.length > 1 ? `(empate — tarjeta repartida entre ${peoresGlobal.length})` : ""}</SLabel>
            {peoresGlobal.map((p, i) => (
              <div key={`${p.grupoId}-${p.id}`} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:i<peoresGlobal.length-1?`1px solid ${D.border}`:"none" }}>
                <Avatar name={String(p.name||'?')} id={p.id||0} size={32} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:14, fontWeight:700, color:D.danger }}>{p.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>{p.grupoNombre}</div>
                </div>
                <div style={{ fontSize:16, fontWeight:900, color:D.danger }}>{fmtVs(p.vsParHC)}</div>
              </div>
            ))}
            {peoresGlobal.length > 1 && (
              <div style={{ fontSize:11, color:D.textSub, marginTop:6, textAlign:"center" }}>
                Cada uno paga ${Math.round((totalJugadoresConScore - peoresGlobal.length) * (torneo.tarjetaVal||10) / peoresGlobal.length)} a cada uno de los demás {totalJugadoresConScore - peoresGlobal.length} jugadores
              </div>
            )}
          </Card>
        )}

        {/* Resumen global de abandonos */}
        {todosAbandonos.length > 0 && (
          <Card style={{ border:`1px solid ${D.danger}44` }}>
            <SLabel>🚪 Jugadores que abandonaron</SLabel>
            {todosAbandonos.map((a, i) => (
              <div key={i} style={{ padding:"8px 0", borderBottom:i<todosAbandonos.length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ display:"flex", justifyContent:"space-between" }}>
                  <div style={{ fontSize:13, fontWeight:700 }}>{a.name}</div>
                  <div style={{ fontSize:14, fontWeight:900, color:D.danger }}>
                    {a.conCastigo ? "-$"+(a.scorePago+a.tarjetaPago) : "Sin castigo"}
                  </div>
                </div>
                {a.conCastigo && (
                  <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
                    {"Score: $"+a.scorePago+" · Tarjeta: $"+a.tarjetaPago+" (a todos los jugadores)"}
                  </div>
                )}
              </div>
            ))}
            {gananciaXCastigoGlobal > 0 && (
              <div style={{ marginTop:8, paddingTop:8, borderTop:`1px solid ${D.border}`, fontSize:11, color:D.success, fontWeight:700 }}>
                {"Cada jugador activo recibe: +$"+gananciaXCastigoGlobal+" por tarjeta de abandono"}
              </div>
            )}
          </Card>
        )}

        {/* Dinero en vivo */}
        {rankedWithMoney.some(p => p.vsParHC !== null) && (
          <Card>
            <SLabel>💰 ¿Cómo va el dinero? <span style={{ fontSize:10, color:D.textDim, fontWeight:400 }}>(estimado)</span></SLabel>
            {rankedWithMoney.filter(p => p.vsParHC !== null).map((p, pos) => (
              <div key={`${p.grupoId}-${p.id}`} style={{ padding:"9px 0", borderBottom:pos<rankedWithMoney.filter(x=>x.vsParHC!==null).length-1?`1px solid ${D.border}`:"none" }}>
                <div style={{ display:"flex", justifyContent:"space-between", marginBottom:3 }}>
                  <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                    <Avatar name={String(p.name||'?')} id={p.id||0} size={22} />
                    <div>
                      <div style={{ fontSize:13, fontWeight:700 }}>{p.name}</div>
                      <div style={{ fontSize:10, color:D.textDim }}>{p.grupoNombre}</div>
                    </div>
                  </div>
                  <div style={{ fontSize:14, fontWeight:900, color:moneyColor(p.totalM) }}>{fmtMoney(p.totalM)}</div>
                </div>
                <div style={{ fontSize:10, color:D.textSub, paddingLeft:28 }}>
                  Score {fmtMoney(p.scoreM)} · Marcas {fmtMoney(p.marcasM)} · Tarjetas {fmtMoney(p.tarjetasM)}
                  {p.castigoM > 0 ? " · Abandono +" + "$" + p.castigoM : ""}
                </div>
              </div>
            ))}
            <div style={{ fontSize:10, color:D.textDim, textAlign:"center", marginTop:6 }}>Score: global entre todos · Marcas y Tarjetas: dentro de cada grupo</div>
            {(() => {
              const totales = rankedWithMoney.filter(p=>p.vsParHC!==null).map(p=>p.totalM);
              const ganancias = totales.filter(t=>t>0).reduce((a,b)=>a+b,0);
              const perdidas = totales.filter(t=>t<0).reduce((a,b)=>a+b,0);
              const cuadra = ganancias + perdidas === 0;
              return (
                <div style={{ marginTop:10, paddingTop:10, borderTop:`1px solid ${D.border}`, display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                  <div style={{ fontSize:11, color:D.textSub }}>
                    <span style={{ color:D.success, fontWeight:700 }}>+{"$"+String(ganancias)}</span>
                    <span style={{ color:D.textDim, margin:"0 6px" }}>vs</span>
                    <span style={{ color:D.danger, fontWeight:700 }}>-{"$"+String(Math.abs(perdidas))}</span>
                  </div>
                  <div style={{ fontSize:11, fontWeight:700, color:cuadra?D.success:D.danger }}>
                    {cuadra ? "✓ Cuadra" : `⚠️ Dif $${ganancias+perdidas}`}
                  </div>
                </div>
              );
            })()}
          </Card>
        )}

        {/* Resultados por grupo */}
        {grupos.map(([gid, g]) => {
          const gPlayers = Array.isArray(g.players) ? g.players : Object.values(g.players||{});
          const gScores = Array.isArray(g.scores) ? g.scores : Object.values(g.scores||{});
          const gFullScoresDisp = gScores.map(row => pars.map((par,h)=>{const v=toArr(row)[h];return(v===null||v===undefined)?par:v;}));
          const gMarcasRawDisp = g.marcas ? (Array.isArray(g.marcas) ? g.marcas : Object.values(g.marcas)).map(h=>h?({...h,multi:Array.isArray(h.multi)?h.multi:Object.values(h.multi||{})}):h) : null;
          const gMarcas = reconciliarMarcasBirdieEagle(gMarcasRawDisp, gFullScoresDisp, pars);
          return (
            <Card key={gid}>
              <SLabel>🏌️ {g.nombre || `Grupo ${gid.slice(-3)}`} · Hoyo {(g.hole||0)+1}</SLabel>
              {/* Score por jugador */}
              {gPlayers.map((p, pi) => {
                if (!p || typeof p !== "object") return null;
                const sc = gScores[pi] || [];
                const jugados = toArr(sc).filter(s=>s!==null&&s!==undefined);
                const bruto = jugados.length > 0 ? jugados.reduce((a,b)=>a+b,0) : null;
                return (
                  <div key={pi} style={{ display:"flex", alignItems:"center", gap:8, padding:"7px 0", borderBottom:pi<gPlayers.length-1?`1px solid ${D.border}`:"none" }}>
                    <Avatar name={String(p.name||'?')} id={p.id||pi} size={26} />
                    <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{p.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>HC {hcEf(p.hc, torneo.nHoles||18)}</div>
                    <div style={{ fontSize:13, fontWeight:700, color:D.gold }}>{bruto??'—'} golpes</div>
                  </div>
                );
              })}
              {/* Marcas del grupo */}
              {gMarcas && (() => {
                const gPlayersClean = gPlayers.filter(p => p != null && typeof p === "object");
                const eventos = calcMarcasResumen(gPlayersClean, gMarcas);
                const otorgadas = calcMarcasOtorgadas(eventos);
                const marcaValEf = torneo.marcaVal ?? 10;
                const nActG = Math.max(nActivosMarcas(gPlayersClean), 1);
                return eventos.length > 0 ? (
                  <div style={{ marginTop:10, paddingTop:10, borderTop:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>⭐ Marcas</div>
                    {/* Otorgadas */}
                    {otorgadas.length > 0 && (
                      <div style={{ marginBottom:8, padding:"6px 8px", background:D.bg, borderRadius:6, border:`1px solid ${D.border}` }}>
                        <div style={{ fontSize:9, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:4 }}>Otorgadas</div>
                        {otorgadas.map((o,i) => (
                          <div key={i} style={{ display:"flex", alignItems:"center", gap:6, padding:"3px 0", borderBottom:i<otorgadas.length-1?`1px solid ${D.border}44`:"none" }}>
                            <div style={{ flex:1, fontSize:11, fontWeight:600 }}>{o.name}</div>
                            <div style={{ fontSize:10, color:D.textSub }}>{o.count} marca{o.count!==1?"s":""}</div>
                            <div style={{ fontSize:11, fontWeight:700, color:D.gold, minWidth:44, textAlign:"right" }}>+${(o.ptsTotal * marcaValEf * (nActG-1)).toFixed(0)}</div>
                          </div>
                        ))}
                      </div>
                    )}
                    {eventos.map((ev, i) => (
                      <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0" }}>
                        <div style={{ fontSize:10, color:D.textDim, width:42 }}>{ev.hole>0?`Hoyo ${ev.hole}`:"HC"}</div>
                        <div style={{ flex:1, fontSize:11 }}>{ev.label}</div>
                        <div style={{ fontSize:11, fontWeight:700, color:D.gold }}>{ev.playerName}</div>
                      </div>
                    ))}
                  </div>
                ) : null;
              })()}
              {/* Tarjetas del grupo */}
              {(() => {
                const gTarjetasNorm = normalizeTarjetas(g.tarjetas);
                const conDueno = TARJETAS.filter(tj => {
                  const o = gTarjetasNorm[tj.key];
                  return Array.isArray(o) ? o.length > 0 : (o !== null && o !== undefined);
                });
                return conDueno.length > 0 ? (
                  <div style={{ marginTop:10, paddingTop:10, borderTop:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.danger, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>🃏 Tarjetas</div>
                    {conDueno.map(tj => {
                      const owner = gTarjetasNorm[tj.key];
                      const names = Array.isArray(owner)
                        ? owner.map(i => gPlayers[i]?.name).filter(Boolean).join(" · ")
                        : gPlayers[owner]?.name || "—";
                      const esPeorScore = tj.key === "peorscore";
                      return (
                        <div key={tj.key} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", fontSize:11, padding:"4px 0", borderBottom:`1px solid ${D.border}44` }}>
                          <div>
                            <span style={{ color:D.textSub }}>{tj.label}</span>
                            {esPeorScore && <span style={{ fontSize:9, color:D.textDim, marginLeft:4 }}>(en este grupo)</span>}
                          </div>
                          <span style={{ fontWeight:700, color:D.danger }}>{names}</span>
                        </div>
                      );
                    })}
                  </div>
                ) : null;
              })()}
              {/* Abandonos del grupo */}
              {(() => {
                const abandonos = g.abandonos ? (Array.isArray(g.abandonos) ? g.abandonos : Object.values(g.abandonos)) : [];
                return abandonos.length > 0 ? (
                  <div style={{ marginTop:10, paddingTop:10, borderTop:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.danger, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>🚪 Abandonos</div>
                    {abandonos.map((c, i) => (
                      <div key={i} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", fontSize:11, padding:"4px 0" }}>
                        <div>
                          <span style={{ fontWeight:700 }}>{c.name}</span>
                          <span style={{ color:D.textSub, marginLeft:4 }}>{c.conCastigo ? "con castigo" : "sin castigo"}</span>
                        </div>
                        <span style={{ fontWeight:700, color:D.danger }}>
                          {c.conCastigo ? "-$"+(c.scorePago+c.tarjetaPago) : "$0"}
                        </span>
                      </div>
                    ))}
                  </div>
                ) : null;
              })()}
            </Card>
          );
        })}

        {/* Estado de grupos */}
        <Card>
          <SLabel>📊 Estado de grupos</SLabel>
          {grupos.map(([gid, g]) => {
            const finalizado = g.status === "finalizada";
            const enJuego = g.status === "en_juego";
            const tieneScores = (() => {
              const sc = Array.isArray(g.scores) ? g.scores : Object.values(g.scores||{});
              return sc.length > 0 && sc.some(row => {
                const r = Array.isArray(row) ? row : Object.values(row||{});
                return r.some(v => v !== null && v !== undefined);
              });
            })();
            return (
              <div key={gid} style={{ padding:"10px 0", borderBottom:`1px solid ${D.border}` }}>
                <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                  <div style={{ width:10, height:10, borderRadius:"50%", background:finalizado?D.success:D.gold, flexShrink:0 }} />
                  <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{g.nombre || `Grupo ${gid.slice(-3)}`}</div>
                  <div style={{ fontSize:11, color:finalizado?D.success:D.gold, fontWeight:700 }}>
                    {finalizado ? "✅ Finalizado" : `Hoyo ${(g.hole||0)+1}`}
                  </div>
                </div>
                {isAdmin && (
                  <div style={{ marginTop:8, paddingLeft:20, display:"flex", gap:8, flexWrap:"wrap" }}>
                    {finalizado && (
                      <button onClick={() => {
                        // Admin general puede entrar al grupo finalizado para revisar/editar
                        // Nota: al salir el grupo puede quedar en en_juego; usar el botón "Marcar finalizado" para re-cerrarlo
                        const tc = {
                          torneoId: torneoId,
                          grupoId: gid,
                          grupoNombre: g.nombre || `Grupo ${gid.slice(-3)}`,
                          campo: torneo.campo, nHoles: torneo.nHoles,
                          apuesta: torneo.apuesta, marcaVal: torneo.marcaVal, tarjetaVal: torneo.tarjetaVal,
                          nombre: torneo.nombre,
                          rondaActiva: { ...g, status: "en_juego" }, // admin puede editar aunque esté finalizado
                        };
                        try { localStorage.setItem("h19-admin-grupo-override", JSON.stringify(tc)); } catch(e) {}
                        window.location.href = `${window.location.pathname}?admingrupo=${gid}`;
                      }} style={{ fontSize:11, padding:"5px 12px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, fontWeight:700, cursor:"pointer" }}>
                        🔑 Entrar como Admin General
                      </button>
                    )}
                    {enJuego && tieneScores && (
                      <button
                        onClick={() => marcarGrupoFinalizado(gid)}
                        disabled={marcandoFinalizado === gid}
                        style={{ fontSize:11, padding:"5px 12px", border:`1px solid ${D.success}`, borderRadius:8, background:D.greenBg||"#1a3a1a", color:D.success, fontWeight:700, cursor:"pointer", opacity: marcandoFinalizado===gid ? 0.6 : 1 }}>
                        {marcandoFinalizado === gid ? "Marcando..." : "✅ Marcar como Finalizado"}
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </Card>

        {(isAdmin || canClose) && grupos.length > 0 && grupos.every(([,g]) => g.status === "finalizada") && (
          <CerrarTorneoPanel torneoId={torneoId} torneo={torneo} grupos={grupos} allPlayers={allPlayers} ranked={ranked} pars={pars} onCerrado={() => {
            try { localStorage.removeItem("h19-torneo-admin"); } catch(e) {}
            try { localStorage.removeItem("h19-jugador-torneo"); } catch(e) {}
            if (onExit) onExit(); else window.location.href = window.location.pathname;
          }} />
        )}

        {(isAdmin || canClose) && grupos.some(([,g]) => g.status !== "finalizada") && (
          <div style={{ background:D.goldDim, border:`1px solid ${D.gold}`, borderRadius:12, padding:"12px", marginBottom:12, textAlign:"center", fontSize:12, color:D.gold }}>
            ⏳ Esperando que todos los grupos finalicen...
          </div>
        )}

        <div style={{ textAlign:"center", fontSize:11, color:D.textDim, marginTop:8 }}>Vista en vivo · Actualización automática</div>
      </div>
    </div>
  );
}

// ─── TORNEO: VER CÓDIGOS ────────────────────────────────
function TorneoCodigosView({ torneoAdmin, onExit, appStyle }) {
  const [grupos, setGrupos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cambioHoyo, setCambioHoyo] = useState(null); // { grupoId, hoyoActual, hoyoNuevo }
  const [guardandoHoyo, setGuardandoHoyo] = useState(false);

  const cargarGrupos = () => {
    get(ref(db, `torneos/${torneoAdmin.torneoId}`)).then(snap => {
      if (snap.exists()) {
        const t = snap.val();
        const gs = Array.isArray(t.gruposConfig) ? t.gruposConfig : Object.values(t.gruposConfig||{});
        // Enriquecer con jugadores reales de cada grupo
        const gruposFirebase = t.grupos || {};
        const gsEnriquecidos = gs.map(g => {
          const grupoData = gruposFirebase[g.id] || {};
          const playersArr = grupoData.players
            ? (Array.isArray(grupoData.players) ? grupoData.players : Object.values(grupoData.players))
            : (g.players || []);
          return { ...g, players: playersArr, status: grupoData.status };
        });
        setGrupos(gsEnriquecidos);
      }
      setLoading(false);
    }).catch(() => setLoading(false));
  };

  useEffect(() => {
    cargarGrupos();
    const interval = setInterval(cargarGrupos, 30000);
    return () => clearInterval(interval);
  }, [torneoAdmin.torneoId]);

  const cambiarHoyoSalida = async (grupoId, nuevoHoyo) => {
    setGuardandoHoyo(true);
    try {
      const tid = torneoAdmin.torneoId;
      // 1. Actualizar en gruposConfig (estructura del torneo)
      const snap = await get(ref(db, `torneos/${tid}/gruposConfig`));
      if (snap.exists()) {
        const gc = Array.isArray(snap.val()) ? snap.val() : Object.values(snap.val());
        const updated = gc.map(g => g.id === grupoId ? { ...g, hoyoSalida: nuevoHoyo } : g);
        await set(ref(db, `torneos/${tid}/gruposConfig`), updated);
      }
      // 2. Actualizar en grupos/{gid}/hoyoSalida (vista en vivo lo lee de aquí)
      await set(ref(db, `torneos/${tid}/grupos/${grupoId}/hoyoSalida`), nuevoHoyo);
      // 3. Actualizar codigosGrupo para que el anotador lo lea correcto al entrar
      await set(ref(db, `codigosGrupo/${grupoId}/hoyoSalida`), nuevoHoyo);
      // 4. Actualizar estado local sin recargar todo
      setGrupos(gs => gs.map(g => g.id === grupoId ? { ...g, hoyoSalida: nuevoHoyo } : g));
      setCambioHoyo(null);
    } catch(e) {
      console.error("Error cambiando hoyo:", e);
    }
    setGuardandoHoyo(false);
  };

  const torneoUrl = `${window.location.origin}${window.location.pathname}?torneo=${torneoAdmin.torneoId}`;

  return (
    <div style={appStyle}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"16px 16px 12px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <div>
          <div style={{ fontSize:18, fontWeight:900, color:D.gold }}>Códigos del torneo</div>
          <div style={{ fontSize:12, color:D.textSub }}>{torneoAdmin.nombre}</div>
        </div>
        <div style={{ display:"flex", gap:8, alignItems:"center" }}>
          <button onClick={cargarGrupos} style={{ fontSize:12, color:D.gold, background:D.goldDim, border:`1px solid ${D.gold}44`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>🔄 Actualizar</button>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Volver</button>
        </div>
      </div>
      <div style={{ padding:"12px" }}>
        {/* Link del torneo */}
        <Card>
          <SLabel>👀 Link del torneo en vivo</SLabel>
          <div style={{ display:"flex", gap:8 }}>
            <button onClick={() => {
              const msg = `🏆 H19 — *${torneoAdmin.nombre}*\nVer todos los grupos en vivo: ${torneoUrl}`;
              window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank");
            }} style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:"#25D366", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
              💬 Compartir por WhatsApp
            </button>
            <button onClick={() => { if (navigator.clipboard) navigator.clipboard.writeText(torneoUrl); }}
              style={{ flex:1, padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
              📋 Copiar link
            </button>
          </div>
        </Card>

        {loading && <div style={{ textAlign:"center", color:D.textSub, padding:20 }}>Cargando grupos...</div>}

        {/* Código por grupo */}
        {grupos.map((g, i) => (
          <Card key={g.id||i}>
            <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:6 }}>
              <SLabel style={{ marginBottom:0 }}>Grupo {i+1}: {g.nombre}</SLabel>
              <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                <div style={{ fontSize:10, color: g.status==="finalizada"?D.success:g.status==="en_juego"?D.gold:D.textSub, fontWeight:700 }}>
                  {g.status==="finalizada"?"✅ Finalizado":g.status==="en_juego"?"🟡 En juego":"⏳ Sin iniciar"}
                </div>
                <div style={{ fontSize:11, color:D.textSub }}>{g.players?.length||0} jug.</div>
              </div>
            </div>
            <div style={{ fontSize:30, fontWeight:900, letterSpacing:4, color:D.gold, textAlign:"center", padding:"10px 0" }}>{g.id}</div>
            <div style={{ textAlign:"center", marginBottom:8 }}><span style={{ fontSize:12, color:D.gold, fontWeight:700, background:D.goldDim, padding:"3px 10px", borderRadius:20 }}>{"Sale del hoyo "+(g.hoyoSalida||1)}</span>
              <button onClick={() => setCambioHoyo({ grupoId: g.id, hoyoActual: g.hoyoSalida||1, hoyoNuevo: g.hoyoSalida||1 })}
                style={{ marginLeft:8, fontSize:11, color:D.textSub, background:"transparent", border:`1px solid ${D.border}`, borderRadius:8, padding:"2px 8px", cursor:"pointer" }}>
                ✏️ Cambiar hoyo
              </button>
            </div>
            {/* Jugadores del grupo */}
            {(g.players||[]).length > 0 ? (
              <div style={{ marginBottom:10, background:D.surface, borderRadius:10, padding:"8px 10px" }}>
                <div style={{ fontSize:10, fontWeight:700, color:D.textSub, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Jugadores</div>
                {(g.players||[]).map((p,pi) => (
                  <div key={pi} style={{ display:"flex", alignItems:"center", gap:6, padding:"5px 0", borderBottom:pi<(g.players||[]).length-1?`1px solid ${D.border}`:"none" }}>
                    <Avatar name={String(p.name||'?')} id={p.id||pi} size={24} />
                    <span style={{ fontSize:13, fontWeight:600, flex:1 }}>{p.name}</span>
                    <span style={{ fontSize:11, color:D.gold, fontWeight:700 }}>HC {p.hc}</span>
                  </div>
                ))}
              </div>
            ) : (
              <div style={{ marginBottom:10, padding:"8px", background:D.surface, borderRadius:8, textAlign:"center", fontSize:11, color:D.textDim }}>
                Sin jugadores aún — esperando que el admin del grupo ingrese
              </div>
            )}
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={() => {
                const playersStr = (g.players||[]).map(p=>`- ${p.name} (HC ${p.hc})`).join('\n');
                const msg = `🏌️ H19 Golf — *${torneoAdmin.nombre}*\n*Tu grupo: ${g.nombre}*\n${playersStr ? `Jugadores:\n${playersStr}\n\n` : ""}*Código para ingresar: ${g.id}*\nAbre la app: ${window.location.origin}\n-> "Entrar con código de grupo"\n\nVer torneo en vivo: ${torneoUrl}`;
                window.open(`https://wa.me/?text=${encodeURIComponent(msg)}`, "_blank");
              }} style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:"#25D366", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                💬 Reenviar por WhatsApp
              </button>
              <button onClick={() => { if (navigator.clipboard) navigator.clipboard.writeText(g.id); }}
                style={{ flex:1, padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                📋 Copiar código
              </button>
            </div>
          </Card>
        ))}
      </div>

      {/* Modal cambiar hoyo de salida */}
      {cambioHoyo && (
        <div style={{ position:"fixed", inset:0, background:"#000a", zIndex:1000, display:"flex", alignItems:"flex-end" }}>
          <div style={{ background:D.card, borderRadius:"16px 16px 0 0", padding:20, width:"100%", maxHeight:"70vh", overflowY:"auto" }}>
            <div style={{ fontSize:15, fontWeight:900, color:D.gold, marginBottom:4 }}>Cambiar hoyo de salida</div>
            <div style={{ fontSize:11, color:D.textSub, marginBottom:16 }}>
              {"Hoyo actual: " + cambioHoyo.hoyoActual + " → Selecciona el nuevo hoyo"}
            </div>
            <div style={{ display:"grid", gridTemplateColumns:"repeat(6,1fr)", gap:8, marginBottom:16 }}>
              {Array.from({length:18},(_,i)=>i+1).map(h => (
                <button key={h} onClick={() => setCambioHoyo(c=>({...c,hoyoNuevo:h}))}
                  style={{ padding:"10px 4px", border:"2px solid "+(cambioHoyo.hoyoNuevo===h?D.gold:D.border), borderRadius:10, background:cambioHoyo.hoyoNuevo===h?D.goldDim:"transparent", color:cambioHoyo.hoyoNuevo===h?D.gold:D.text, fontSize:13, fontWeight:cambioHoyo.hoyoNuevo===h?900:400, cursor:"pointer" }}>
                  {h}
                </button>
              ))}
            </div>
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={() => setCambioHoyo(null)}
                style={{ flex:1, padding:"12px", border:"1px solid "+D.border, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
                Cancelar
              </button>
              <button onClick={() => cambiarHoyoSalida(cambioHoyo.grupoId, cambioHoyo.hoyoNuevo)} disabled={guardandoHoyo}
                style={{ flex:2, padding:"12px", border:"none", borderRadius:10, background:D.gold, color:"#000", fontSize:13, fontWeight:700, cursor:"pointer", opacity:guardandoHoyo?0.7:1 }}>
                {guardandoHoyo ? "Guardando..." : "Cambiar al hoyo " + cambioHoyo.hoyoNuevo}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── GESTION DE JUGADORES ────────────────────────────────


// ─── PANEL DE JUGADORES ────────────────────────────────
function JugadoresPanel(props) {
  const { players, castigos, dir, torneoConfig,
    jugadoresPinOk, jugadoresPinInput, setJugadoresPinInput,
    jugadoresPinError, setJugadoresPinError, setJugadoresPinOk,
    abandonandoIdx, setAbandonandoIdx,
    agregandoJugador, setAgregandoJugador,
    totalJugadoresTorneoAdmin, setTotalJugadoresTorneoAdmin,
    apuesta, tarjetaVal, onEliminar, onAgregar, onToggleOpts } = props;

  // PIN check en modo torneo
  if (torneoConfig && !jugadoresPinOk) {
    return (
      <Card>
        <SLabel>Acceso restringido</SLabel>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:12, textAlign:"center" }}>
          Solo el admin general puede modificar jugadores
        </div>
        <input type="password" value={jugadoresPinInput}
          onChange={e => setJugadoresPinInput(e.target.value)}
          placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:"12px", border:"1px solid "+D.border, borderRadius:10, background:D.surface, color:D.text, fontSize:20, textAlign:"center", letterSpacing:6, fontWeight:700, boxSizing:"border-box", marginBottom:8 }} />
        {jugadoresPinError && (
          <div style={{ color:D.danger, fontSize:12, textAlign:"center", marginBottom:8 }}>PIN incorrecto</div>
        )}
        <Btn onClick={() => {
          if (jugadoresPinInput === ADMIN_PIN) {
            setJugadoresPinOk(true);
            setJugadoresPinError(false);
            setJugadoresPinInput("");
          } else {
            setJugadoresPinError(true);
          }
        }}>Entrar</Btn>
      </Card>
    );
  }

  // Modal de confirmacion abandono
  if (abandonandoIdx !== null && players[abandonandoIdx]) {
    const pAbandono = players[abandonandoIdx];
    const idxAbandono = abandonandoIdx;
    const totalJ = (torneoConfig && totalJugadoresTorneoAdmin > 0) ? totalJugadoresTorneoAdmin : players.length;
    const costoScore = apuesta;
    const costoTarjeta = tarjetaVal * (totalJ - 1);
    const costoTotal = costoScore + costoTarjeta;

    return (
      <Card>
        <SLabel>Eliminar jugador</SLabel>
        <div style={{ fontSize:14, fontWeight:700, marginBottom:12 }}>{pAbandono.name} abandona la ronda</div>
        {torneoConfig && (
          <div style={{ marginBottom:12, padding:12, background:D.goldDim, border:"1px solid "+D.gold+"44", borderRadius:10 }}>
            <div style={{ fontSize:12, color:D.gold, fontWeight:700, marginBottom:8 }}>
              ⚠️ Total de jugadores en el torneo completo
            </div>
            <div style={{ fontSize:11, color:D.textSub, marginBottom:8 }}>
              {"Ajusta al número total de jugadores en todos los grupos (actualmente: "+players.length+" en este grupo)"}
            </div>
            <div style={{ display:"flex", alignItems:"center", gap:12 }}>
              <button
                onClick={() => setTotalJugadoresTorneoAdmin(t => Math.max(players.length, (t || players.length) - 1))}
                style={{ width:40, height:40, borderRadius:"50%", border:"1px solid "+D.border, background:D.surface, color:D.text, fontSize:22, cursor:"pointer", fontWeight:700 }}>
                -
              </button>
              <div style={{ flex:1, textAlign:"center" }}>
                <div style={{ fontSize:32, fontWeight:900, color:D.gold }}>
                  {totalJugadoresTorneoAdmin || players.length}
                </div>
                <div style={{ fontSize:10, color:D.textSub }}>jugadores en el torneo</div>
              </div>
              <button
                onClick={() => setTotalJugadoresTorneoAdmin(t => (t || players.length) + 1)}
                style={{ width:40, height:40, borderRadius:"50%", border:"1px solid "+D.gold, background:D.goldDim, color:D.gold, fontSize:22, cursor:"pointer", fontWeight:700 }}>
                +
              </button>
            </div>
          </div>
        )}
        <div style={{ background:D.redBg, border:"1px solid "+D.danger+"44", borderRadius:10, padding:12, marginBottom:12 }}>
          <div style={{ fontSize:13, fontWeight:700, color:D.danger, marginBottom:4 }}>Con castigo</div>
          <div style={{ fontSize:12, color:D.textSub }}>{"Score: $" + costoScore}</div>
          <div style={{ fontSize:12, color:D.textSub }}>{"Tarjeta: $" + tarjetaVal + " x " + (totalJ-1) + " = $" + costoTarjeta}</div>
          <div style={{ fontSize:14, fontWeight:900, color:D.danger, marginTop:6 }}>{"Total que paga: $" + costoTotal}</div>
        </div>
        <div style={{ display:"flex", gap:8, marginBottom:8 }}>
          <button
            onClick={() => onEliminar(idxAbandono, true)}
            style={{ flex:1, padding:"12px", border:"none", borderRadius:10, background:D.danger, color:"#fff", fontSize:14, fontWeight:700, cursor:"pointer" }}>
            {"Con castigo -$" + costoTotal}
          </button>
          <button
            onClick={() => onEliminar(idxAbandono, false)}
            style={{ flex:1, padding:"12px", border:"1px solid "+D.border, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
            Sin castigo
          </button>
        </div>
        <button
          onClick={() => setAbandonandoIdx(null)}
          style={{ width:"100%", padding:"8px", border:"none", background:"transparent", color:D.textDim, fontSize:12, cursor:"pointer" }}>
          Cancelar
        </button>
      </Card>
    );
  }

  // Pantalla de agregar jugador
  if (agregandoJugador) {
    const disponibles = dir.filter(p => !players.find(pl => pl.id === p.id));
    return (
      <Card>
        <SLabel>Agregar jugador</SLabel>
        {disponibles.length === 0 && (
          <div style={{ textAlign:"center", color:D.textSub, padding:16 }}>
            Todos estan en la ronda
          </div>
        )}
        {disponibles.slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p => (
          <div key={p.id}
            onClick={() => onAgregar(p)}
            style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 0", borderBottom:"1px solid "+D.border, cursor:"pointer" }}>
            <Avatar name={p.name} id={p.id} size={30} />
            <div style={{ flex:1 }}>
              <div style={{ fontSize:13, fontWeight:600 }}>{p.name}</div>
              <div style={{ fontSize:11, color:D.textSub }}>{"HC " + p.hc}</div>
            </div>
            <div style={{ fontSize:12, color:D.gold, fontWeight:700 }}>+ Agregar</div>
          </div>
        ))}
        <button
          onClick={() => setAgregandoJugador(false)}
          style={{ width:"100%", marginTop:10, padding:"10px", border:"1px solid "+D.border, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
          Cancelar
        </button>
      </Card>
    );
  }

  // Lista de jugadores activos
  return (
    <div>
      <Card>
        <SLabel>Jugadores en la ronda</SLabel>
        <div style={{ display:"flex", alignItems:"center", marginBottom:8, paddingBottom:8, borderBottom:"1px solid "+D.border }}>
          <div style={{ flex:1, fontSize:10, color:D.textSub }}>Jugador</div>
          {["Score","Marcas","Tarjetas"].map(o => (
            <div key={o} style={{ width:50, textAlign:"center", fontSize:9, color:D.gold, fontWeight:700 }}>{o}</div>
          ))}
          <div style={{ width:44 }}></div>
        </div>
        {players.map((p, pi) => {
          const opts = p.opts || {score:true, marcas:true, tarjetas:true};
          return (
            <div key={p.id||pi} style={{ display:"flex", alignItems:"center", gap:2, padding:"6px 0", borderBottom:"1px solid "+D.border }}>
              <div style={{ flex:1, display:"flex", alignItems:"center", gap:6 }}>
                <Avatar name={p.name} id={p.id||pi} size={24} />
                <div>
                  <div style={{ fontSize:12, fontWeight:600 }}>{p.name}</div>
                  <div style={{ fontSize:10, color:D.textSub }}>{"HC "+p.hc}</div>
                </div>
              </div>
              {["score","marcas","tarjetas"].map(key => (
                <div key={key} style={{ width:50, display:"flex", justifyContent:"center" }}
                  onClick={() => onToggleOpts(pi, { ...opts, [key]: opts[key]!==false ? false : true })}>
                  <div style={{ width:26, height:26, borderRadius:6,
                    border:"2px solid "+(opts[key]!==false ? D.gold : D.border),
                    background:opts[key]!==false ? D.goldDim : "transparent",
                    display:"flex", alignItems:"center", justifyContent:"center",
                    fontSize:13, color:D.gold, fontWeight:700, cursor:"pointer" }}>
                    {opts[key]!==false ? "✓" : ""}
                  </div>
                </div>
              ))}
              <button onClick={() => setAbandonandoIdx(pi)}
                style={{ width:44, padding:"4px 2px", border:"1px solid "+D.danger+"44", borderRadius:8, background:D.redBg, color:D.danger, fontSize:9, fontWeight:700, cursor:"pointer" }}>
                Salir
              </button>
            </div>
          );
        })}
        {castigos.length > 0 && (
          <div style={{ marginTop:10, paddingTop:10, borderTop:"1px solid "+D.border }}>
            <div style={{ fontSize:11, fontWeight:700, color:D.danger, marginBottom:6 }}>
              Jugadores que abandonaron:
            </div>
            {castigos.map((c, i) => (
              <div key={i} style={{ display:"flex", justifyContent:"space-between", fontSize:12, padding:"4px 0" }}>
                <span style={{ fontWeight:600 }}>{c.name}</span>
                <span style={{ color:D.danger, fontWeight:700 }}>
                  {c.conCastigo ? ("-$" + (c.scorePago + c.tarjetaPago)) : "Sin castigo"}
                </span>
              </div>
            ))}
          </div>
        )}
      </Card>
      <button
        onClick={() => setAgregandoJugador(true)}
        style={{ width:"100%", padding:"12px", border:"1px dashed "+D.gold, borderRadius:12, background:"transparent", color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer", marginBottom:8 }}>
        Agregar jugador
      </button>
    </div>
  );
}

// ─── MODAL ABANDONO ────────────────────────────────
function AbandonoModal({ player, pi, players, apuesta, tarjetaVal, castigos, setCastigos, scores, setScores, marcas, setMarcas, setPlayers, pars, hole, campo, rondaId, grupoNombre, tarjetas, updateGame, onClose }) {
  const restantes = players.length - 1;
  const castScore = apuesta;
  const castTarjeta = tarjetaVal * restantes;
  const castTotal = castScore + castTarjeta;

  const eliminar = (conCastigo) => {
    const nuevoCastigos = [...castigos, { name:player.name, conCastigo, scorePago:conCastigo?castScore:0, tarjetaPago:conCastigo?castTarjeta:0 }];
    setCastigos(nuevoCastigos);
    const newPlayers = players.filter((_,i)=>i!==pi);
    const newScores = scores.filter((_,i)=>i!==pi);
    const newMarcas = marcas.map(m => {
      if (!m) return m;
      const newMulti = (Array.isArray(m.multi)?m.multi:Object.values(m.multi||{})).filter((_,i)=>i!==pi);
      const newOyes = m.oyes===pi?null:(m.oyes>pi?m.oyes-1:m.oyes);
      const newReg = m.regulation===pi?null:(m.regulation>pi?m.regulation-1:m.regulation);
      return {...m, multi:newMulti, oyes:newOyes, regulation:newReg};
    });
    setPlayers(newPlayers); setScores(newScores); setMarcas(newMarcas);
    const state = { players:newPlayers, pars, scores:newScores, marcas:newMarcas, tarjetas, hole, campo, status:"en_juego", rondaId, grupoNombre, abandonos:nuevoCastigos };
    updateGame(state);
    onClose();
  };

  return (
    <div style={{ position:"fixed", inset:0, background:"rgba(0,0,0,0.7)", zIndex:200, display:"flex", alignItems:"center", justifyContent:"center", padding:20 }}>
      <div style={{ background:D.card, borderRadius:16, padding:24, width:"100%", maxWidth:360 }}>
        <div style={{ fontSize:16, fontWeight:700, marginBottom:4 }}>🚪 {player.name} abandona</div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:16 }}>Elige si el jugador se va con o sin castigo</div>
        <div style={{ background:D.redBg, border:`1px solid ${D.danger}44`, borderRadius:10, padding:12, marginBottom:12 }}>
          <div style={{ fontSize:13, fontWeight:700, color:D.danger, marginBottom:6 }}>Con castigo</div>
          <div style={{ fontSize:12, color:D.textSub }}>
            Score: <strong style={{color:D.text}}>{"$"+String(castScore)}</strong> + Tarjeta: <strong style={{color:D.text}}>{"$"+String(tarjetaVal)} x {restantes} = {"$"+String(castTarjeta)}</strong>
          </div>
          <div style={{ fontSize:13, fontWeight:900, color:D.danger, marginTop:4 }}>Total que paga: {"$"+String(castTotal)}</div>
          <div style={{ fontSize:10, color:D.textDim, marginTop:4 }}>Repartido entre los {restantes} jugadores restantes</div>
        </div>
        <div style={{ display:"flex", gap:8, marginBottom:12 }}>
          <button onClick={() => eliminar(true)} style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:D.danger, color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer" }}>
            Con castigo
          </button>
          <button onClick={() => eliminar(false)} style={{ flex:1, padding:"10px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, fontWeight:600, cursor:"pointer" }}>
            Sin castigo
          </button>
        </div>
        <button onClick={onClose} style={{ width:"100%", padding:"8px", border:"none", background:"transparent", color:D.textDim, fontSize:12, cursor:"pointer" }}>
          Cancelar
        </button>
      </div>
    </div>
  );
}

// ─── BAR ADMIN SCREEN ─────────────────────────────
function BarAdminScreen({ onExit }) {
  const D_BAR = { bg:"#0A0A0A", surface:"#161616", border:"#2A2A2A", text:"#F5F5F5", textSub:"#888", gold:"#D4A843", goldDim:"rgba(212,168,67,0.12)", danger:"#C62828", success:"#4CAF50" };
  const [whatsapp, setWhatsapp] = useState("");
  const [smsNumber, setSmsNumber] = useState("");
  const [menu, setMenu] = useState({ bebidas:[], comida:[], snacks:[] });
  const [newItem, setNewItem] = useState({ bebidas:"", comida:"", snacks:"" });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savingSms, setSavingSms] = useState(false);
  const [tab, setTab] = useState("bebidas");

  const toArr = (x) => {
    if (!x) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object') return Object.values(x);
    return [];
  };

  useEffect(() => {
    const r = ref(db, "bar");
    const unsub = onValue(r, snap => {
      const val = snap.val() || {};
      const rawMenu = val.menu || {};
      setMenu({
        bebidas: toArr(rawMenu.bebidas),
        comida:  toArr(rawMenu.comida),
        snacks:  toArr(rawMenu.snacks),
      });
      setWhatsapp(val.config?.whatsapp || "");
      setSmsNumber(val.config?.sms || "");
      setLoading(false);
    }, (err) => {
      console.error("BarAdmin Firebase error:", err);
      setLoading(false);
    });
    // Fallback: si Firebase no responde en 5s, mostrar pantalla vacía
    const timer = setTimeout(() => setLoading(false), 5000);
    return () => { unsub(); clearTimeout(timer); };
  }, []);

  const saveWhatsapp = async () => {
    setSaving(true);
    await set(ref(db, "bar/config/whatsapp"), whatsapp.replace(/\s/g,""));
    setSaving(false);
  };

  const saveSms = async () => {
    setSavingSms(true);
    await set(ref(db, "bar/config/sms"), smsNumber.replace(/\s/g,""));
    setSavingSms(false);
  };

  const addItem = async (cat) => {
    const texto = newItem[cat].trim();
    if (!texto) return;
    // Actualizar optimistamente el estado local
    const listaActual = menu[cat] || [];
    const listaNueva = [...listaActual, texto];
    setMenu(prev => ({ ...prev, [cat]: listaNueva }));
    setNewItem(prev => ({ ...prev, [cat]: "" }));
    try {
      await set(ref(db, `bar/menu/${cat}`), listaNueva);
    } catch(e) {
      console.error("Error guardando en Firebase:", e);
      // Revertir si falla
      setMenu(prev => ({ ...prev, [cat]: listaActual }));
      alert("Error al guardar: " + e.message);
    }
  };

  const removeItem = async (cat, idx) => {
    const listaActual = menu[cat] || [];
    const listaNueva = listaActual.filter((_,i) => i !== idx);
    setMenu(prev => ({ ...prev, [cat]: listaNueva }));
    try {
      await set(ref(db, `bar/menu/${cat}`), listaNueva.length > 0 ? listaNueva : null);
    } catch(e) {
      console.error("Error eliminando de Firebase:", e);
      setMenu(prev => ({ ...prev, [cat]: listaActual }));
      alert("Error al eliminar: " + e.message);
    }
  };

  const tabLabels = { bebidas:"🍺 Bebidas", comida:"🍽 Comida", snacks:"🍿 Snacks" };

  if (loading) return (
    <div style={{ minHeight:"100vh", background:D_BAR.bg, display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ color:D_BAR.textSub }}>Cargando...</div>
    </div>
  );

  return (
    <div style={{ fontFamily:"-apple-system,sans-serif", background:D_BAR.bg, minHeight:"100vh", maxWidth:420, margin:"0 auto" }}>
      <div style={{ background:D_BAR.surface, borderBottom:`1px solid ${D_BAR.border}`, padding:"16px 16px 12px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <div>
          <div style={{ fontSize:20, fontWeight:900, color:D_BAR.gold }}>🍹 Admin · BAR</div>
          <div style={{ fontSize:11, color:D_BAR.textSub }}>Configuración del menú y contacto</div>
        </div>
        <button onClick={onExit} style={{ fontSize:12, color:D_BAR.textSub, background:"none", border:`1px solid ${D_BAR.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
      </div>

      <div style={{ padding:"12px 16px" }}>
        {/* WhatsApp del bar */}
        <div style={{ background:D_BAR.surface, borderRadius:12, padding:"14px", marginBottom:14, border:`1px solid ${D_BAR.border}` }}>
          <div style={{ fontSize:12, fontWeight:700, color:D_BAR.gold, marginBottom:8 }}>💬 WhatsApp del BAR</div>
          <div style={{ fontSize:11, color:D_BAR.textSub, marginBottom:8 }}>Número al que se enviarán los pedidos (incluir código de país, ej: 522221234567)</div>
          <div style={{ display:"flex", gap:8 }}>
            <input value={whatsapp} onChange={e => setWhatsapp(e.target.value)} placeholder="52XXXXXXXXXX" type="tel"
              style={{ flex:1, padding:"10px 12px", border:`1px solid ${D_BAR.border}`, borderRadius:10, background:D_BAR.bg, color:D_BAR.text, fontSize:14 }} />
            <button onClick={saveWhatsapp} disabled={saving} style={{ padding:"10px 14px", border:"none", borderRadius:10, background:"#25D366", color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer" }}>
              {saving ? "..." : "Guardar"}
            </button>
          </div>
          {whatsapp && <div style={{ fontSize:11, color:D_BAR.success, marginTop:6 }}>✓ wa.me/{whatsapp.replace(/\D/g,"")}</div>}
        </div>

        {/* SMS del bar */}
        <div style={{ background:D_BAR.surface, borderRadius:12, padding:"14px", marginBottom:14, border:`1px solid ${D_BAR.border}` }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#4FC3F7", marginBottom:8 }}>📱 SMS del BAR</div>
          <div style={{ fontSize:11, color:D_BAR.textSub, marginBottom:8 }}>Número para pedidos por SMS (incluir código de país, ej: 522221234567)</div>
          <div style={{ display:"flex", gap:8 }}>
            <input value={smsNumber} onChange={e => setSmsNumber(e.target.value)} placeholder="52XXXXXXXXXX" type="tel"
              style={{ flex:1, padding:"10px 12px", border:`1px solid ${D_BAR.border}`, borderRadius:10, background:D_BAR.bg, color:D_BAR.text, fontSize:14 }} />
            <button onClick={saveSms} disabled={savingSms} style={{ padding:"10px 14px", border:"none", borderRadius:10, background:"#0288D1", color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer" }}>
              {savingSms ? "..." : "Guardar"}
            </button>
          </div>
          {smsNumber && <div style={{ fontSize:11, color:"#4FC3F7", marginTop:6 }}>✓ SMS a +{smsNumber.replace(/\D/g,"")}</div>}
        </div>

        {/* Tabs de categorías */}
        <div style={{ display:"flex", borderBottom:`1px solid ${D_BAR.border}`, marginBottom:12 }}>
          {Object.entries(tabLabels).map(([k, label]) => (
            <button key={k} onClick={() => setTab(k)} style={{ flex:1, padding:"9px 4px", border:"none", background:"transparent", color: tab===k ? D_BAR.gold : D_BAR.textSub, fontSize:11, fontWeight: tab===k ? 700 : 400, borderBottom: tab===k ? `2px solid ${D_BAR.gold}` : "2px solid transparent", cursor:"pointer" }}>
              {label}
            </button>
          ))}
        </div>

        {/* Lista de items */}
        <div style={{ background:D_BAR.surface, borderRadius:12, padding:"12px 14px", marginBottom:12, border:`1px solid ${D_BAR.border}` }}>
          <div style={{ fontSize:12, fontWeight:700, color:D_BAR.gold, marginBottom:10 }}>{tabLabels[tab]}</div>
          {menu[tab].length === 0 && <div style={{ fontSize:12, color:D_BAR.textSub, textAlign:"center", padding:12 }}>Sin productos. Agrega el primero.</div>}
          {menu[tab].map((item, i) => (
            <div key={i} style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"8px 0", borderBottom:`1px solid ${D_BAR.border}` }}>
              <span style={{ fontSize:13, color:D_BAR.text }}>{item}</span>
              <button onClick={() => removeItem(tab, i)} style={{ padding:"4px 10px", border:`1px solid ${D_BAR.danger}44`, borderRadius:8, background:"transparent", color:D_BAR.danger, fontSize:12, cursor:"pointer" }}>✕</button>
            </div>
          ))}
          <div style={{ display:"flex", gap:8, marginTop:12 }}>
            <input value={newItem[tab]} onChange={e => setNewItem(prev => ({...prev,[tab]:e.target.value}))} placeholder={`Nuevo ${tab.slice(0,-1)}...`} onKeyDown={e => e.key==="Enter" && addItem(tab)}
              style={{ flex:1, padding:"10px 12px", border:`1px solid ${D_BAR.border}`, borderRadius:10, background:D_BAR.bg, color:D_BAR.text, fontSize:13 }} />
            <button onClick={() => addItem(tab)} style={{ padding:"10px 14px", border:`1px solid ${D_BAR.gold}`, borderRadius:10, background:D_BAR.goldDim, color:D_BAR.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>+ Agregar</button>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── BAR VIEW ─────────────────────────────────────
function BarView({ onExit, appStyle }) {
  const D_BAR = { bg:"#0A0A0A", surface:"#161616", border:"#2A2A2A", text:"#F5F5F5", textSub:"#888", gold:"#D4A843", goldDim:"rgba(212,168,67,0.12)", danger:"#C62828", success:"#4CAF50" };
  const [tab, setTab] = useState("bebidas");
  const [menu, setMenu] = useState({ bebidas:[], comida:[], snacks:[] });
  const [cantidades, setCantidades] = useState({});
  const [hoyo, setHoyo] = useState(null); // null = sin selección, número 1-9
  const [nombre, setNombre] = useState("");
  const [whatsapp, setWhatsapp] = useState("");
  const [smsNumber, setSmsNumber] = useState("");
  const [loading, setLoading] = useState(true);
  const [enviando, setEnviando] = useState(false);
  const [enviado, setEnviado] = useState(false);
  const [canal, setCanal] = useState("whatsapp"); // "whatsapp" | "sms"

  const toArr = (x) => {
    if (!x) return [];
    if (Array.isArray(x)) return x;
    if (typeof x === 'object') return Object.values(x);
    return [];
  };

  useEffect(() => {
    const r = ref(db, "bar");
    const unsub = onValue(r, snap => {
      const val = snap.val() || {};
      const rawMenu = val.menu || {};
      setMenu({
        bebidas: toArr(rawMenu.bebidas),
        comida:  toArr(rawMenu.comida),
        snacks:  toArr(rawMenu.snacks),
      });
      setWhatsapp(val.config?.whatsapp || "");
      setSmsNumber(val.config?.sms || "");
      setLoading(false);
    }, (err) => {
      console.error("BarView Firebase error:", err);
      setLoading(false);
    });
    const timer = setTimeout(() => setLoading(false), 5000);
    return () => { unsub(); clearTimeout(timer); };
  }, []);

  const setCantidad = (key, delta) => {
    setCantidades(prev => {
      const cur = prev[key] || 0;
      const next = Math.max(0, cur + delta);
      return { ...prev, [key]: next };
    });
  };

  const buildMensaje = () => {
    const cats = [
      { label: "🍺 Bebidas", items: menu.bebidas },
      { label: "🍽 Comida",  items: menu.comida  },
      { label: "🍿 Snacks",  items: menu.snacks  },
    ];
    let lineas = [];
    cats.forEach(({ label, items }) => {
      items.forEach((item, i) => {
        const key = `${label}-${i}`;
        const qty = cantidades[key] || 0;
        if (qty > 0) lineas.push(`  ${item}: ${qty}`);
      });
    });
    if (lineas.length === 0) return null;
    const hoyoStr = hoyo ? `\nHoyo: *${hoyo}*` : "";
    const nombreStr = nombre.trim() ? `\nNombre: *${nombre.trim()}*` : "";
    return `🏌️ *Pedido H19 Golf*${hoyoStr}${nombreStr}\n\n${lineas.join("\n")}`;
  };

  const handleEnviar = () => {
    const msg = buildMensaje();
    if (!msg) { alert("Agrega al menos un producto"); return; }
    if (!hoyo) { alert("Selecciona el número de hoyo"); return; }
    const msgPlain = msg.replace(/\*/g, "");
    if (canal === "whatsapp") {
      if (!whatsapp) { alert("El número de WhatsApp del bar no está configurado"); return; }
      const num = whatsapp.replace(/\D/g, "");
      window.open(`https://wa.me/${num}?text=${encodeURIComponent(msg)}`, "_blank");
    } else {
      if (!smsNumber) { alert("El número SMS del bar no está configurado"); return; }
      const num = smsNumber.replace(/\D/g, "");
      window.open(`sms:+${num}?body=${encodeURIComponent(msgPlain)}`, "_blank");
    }
    setEnviando(true);
    setTimeout(() => { setEnviado(true); setEnviando(false); }, 800);
  };

  const resetPedido = () => {
    setCantidades({});
    setHoyo(null);
    setNombre("");
    setEnviado(false);
  };

  const tabLabels = { bebidas:"🍺 Bebidas", comida:"🍽 Comida", snacks:"🍿 Snacks" };
  const currentItems = menu[tab] || [];
  const totalItems = Object.values(cantidades).reduce((a,b)=>a+b,0);

  if (loading) return (
    <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", minHeight:"100vh", background:D_BAR.bg }}>
      <div style={{ color:D_BAR.textSub, fontSize:14 }}>Cargando menú...</div>
    </div>
  );

  if (enviado) return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", minHeight:"100vh", padding:24, gap:16, background:D_BAR.bg }}>
      <div style={{ fontSize:64 }}>✅</div>
      <div style={{ fontSize:22, fontWeight:800, color:D_BAR.success }}>¡Pedido enviado!</div>
      <div style={{ fontSize:14, color:D_BAR.textSub, textAlign:"center" }}>Tu orden fue enviada al bar vía {canal === "whatsapp" ? "WhatsApp" : "SMS"}. En breve te la llevarán al hoyo {hoyo}{nombre ? `, ${nombre}` : ""}.</div>
      <button onClick={resetPedido} style={{ marginTop:8, padding:"12px 28px", border:"none", borderRadius:12, background:D_BAR.gold, color:"#000", fontSize:15, fontWeight:700, cursor:"pointer" }}>Nuevo pedido</button>
      <button onClick={onExit} style={{ fontSize:13, color:D_BAR.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
    </div>
  );

  return (
    <div style={{ ...appStyle, minHeight:"100vh", background:D_BAR.bg, color:D_BAR.text }}>
      {/* Header */}
      <div style={{ background:D_BAR.surface, borderBottom:`1px solid ${D_BAR.border}`, padding:"16px 16px 12px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
        <div>
          <div style={{ fontSize:24, fontWeight:900, color:D_BAR.gold }}>🍹 BAR</div>
          <div style={{ fontSize:11, color:D_BAR.textSub, letterSpacing:2, textTransform:"uppercase" }}>H19 Golf · Pedidos</div>
        </div>
        <div style={{ display:"flex", gap:8 }}>
          {totalItems > 0 && <div style={{ background:D_BAR.gold, color:"#000", borderRadius:"50%", width:22, height:22, display:"flex", alignItems:"center", justifyContent:"center", fontSize:12, fontWeight:800 }}>{totalItems}</div>}
          <button onClick={onExit} style={{ fontSize:12, color:D_BAR.textSub, background:"none", border:`1px solid ${D_BAR.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display:"flex", borderBottom:`1px solid ${D_BAR.border}`, background:D_BAR.surface }}>
        {Object.entries(tabLabels).map(([k, label]) => (
          <button key={k} onClick={() => setTab(k)} style={{ flex:1, padding:"10px 4px", border:"none", background:"transparent", color: tab===k ? D_BAR.gold : D_BAR.textSub, fontSize:12, fontWeight: tab===k ? 700 : 400, borderBottom: tab===k ? `2px solid ${D_BAR.gold}` : "2px solid transparent", cursor:"pointer" }}>
            {label}
          </button>
        ))}
      </div>

      <div style={{ padding:"12px 16px", paddingBottom:220 }}>
        {/* Productos */}
        {currentItems.length === 0 ? (
          <div style={{ textAlign:"center", color:D_BAR.textSub, padding:32, fontSize:13 }}>Sin productos en esta categoría</div>
        ) : currentItems.map((item, i) => {
          const key = `${tabLabels[tab]}-${i}`;
          const qty = cantidades[key] || 0;
          return (
            <div key={key} style={{ display:"flex", alignItems:"center", justifyContent:"space-between", padding:"12px 0", borderBottom:`1px solid ${D_BAR.border}` }}>
              <div style={{ fontSize:14, color:D_BAR.text, flex:1, fontWeight:500 }}>{item}</div>
              <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                <button onClick={() => setCantidad(key, -1)} disabled={qty===0} style={{ width:32, height:32, borderRadius:"50%", border:`2px solid ${qty===0?"#444":D_BAR.gold}`, background: qty===0?"transparent":D_BAR.goldDim, color: qty===0?"#444":D_BAR.gold, cursor: qty===0?"default":"pointer", fontSize:20, fontWeight:900, opacity:qty===0?0.35:1, display:"flex", alignItems:"center", justifyContent:"center" }}>−</button>
                <span style={{ fontSize:17, fontWeight:800, color:qty>0?D_BAR.gold:"#555", minWidth:28, textAlign:"center" }}>{qty}</span>
                <button onClick={() => setCantidad(key, 1)} style={{ width:32, height:32, borderRadius:"50%", border:`2px solid ${D_BAR.gold}`, background:D_BAR.gold, color:"#000", cursor:"pointer", fontSize:20, fontWeight:900, display:"flex", alignItems:"center", justifyContent:"center" }}>+</button>
              </div>
            </div>
          );
        })}
      </div>

      {/* Footer fijo */}
      <div style={{ position:"fixed", bottom:0, left:"50%", transform:"translateX(-50%)", width:"100%", maxWidth:420, background:D_BAR.surface, borderTop:`1px solid ${D_BAR.border}`, padding:"12px 16px", zIndex:100 }}>

        {/* Nombre */}
        <div style={{ display:"flex", gap:8, marginBottom:8, alignItems:"center" }}>
          <span style={{ fontSize:13, color:D_BAR.textSub, minWidth:70 }}>👤 Nombre:</span>
          <input type="text" value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Tu nombre" style={{ flex:1, padding:"7px 10px", border:`1px solid ${D_BAR.border}`, borderRadius:8, background:D_BAR.bg, color:D_BAR.text, fontSize:14 }} />
        </div>

        {/* Hoyo — cuadrícula 1-9 */}
        <div style={{ marginBottom:10 }}>
          <div style={{ fontSize:12, color:D_BAR.textSub, marginBottom:5 }}>⛳ Hoyo de entrega:</div>
          <div style={{ display:"grid", gridTemplateColumns:"repeat(9,1fr)", gap:4 }}>
            {[1,2,3,4,5,6,7,8,9].map(n => (
              <button key={n} onClick={() => setHoyo(hoyo===n ? null : n)}
                style={{ padding:"7px 0", border:`2px solid ${hoyo===n ? D_BAR.gold : D_BAR.border}`, borderRadius:8, background: hoyo===n ? D_BAR.gold : "transparent", color: hoyo===n ? "#000" : D_BAR.textSub, fontSize:14, fontWeight:800, cursor:"pointer", textAlign:"center" }}>
                {n}
              </button>
            ))}
          </div>
        </div>

        {/* Canal de envío */}
        <div style={{ display:"flex", gap:6, marginBottom:10 }}>
          <button onClick={() => setCanal("whatsapp")} style={{ flex:1, padding:"7px 4px", border:`2px solid ${canal==="whatsapp" ? "#25D366" : D_BAR.border}`, borderRadius:8, background: canal==="whatsapp" ? "rgba(37,211,102,0.15)" : "transparent", color: canal==="whatsapp" ? "#25D366" : D_BAR.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
            💬 WhatsApp
          </button>
          <button onClick={() => setCanal("sms")} style={{ flex:1, padding:"7px 4px", border:`2px solid ${canal==="sms" ? "#4FC3F7" : D_BAR.border}`, borderRadius:8, background: canal==="sms" ? "rgba(79,195,247,0.15)" : "transparent", color: canal==="sms" ? "#4FC3F7" : D_BAR.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
            📱 SMS
          </button>
        </div>

        {/* Botón enviar */}
        <button onClick={handleEnviar} disabled={enviando || totalItems===0} style={{ width:"100%", padding:"13px", border:"none", borderRadius:12, background: totalItems===0 ? D_BAR.border : canal==="whatsapp" ? `linear-gradient(135deg,#25D366,#128C7E)` : `linear-gradient(135deg,#4FC3F7,#0288D1)`, color:"#fff", fontSize:15, fontWeight:700, cursor: totalItems===0 ? "default" : "pointer", opacity: totalItems===0 ? 0.5 : 1, display:"flex", alignItems:"center", justifyContent:"center", gap:8 }}>
          {enviando ? "Enviando..." : `${canal==="whatsapp"?"💬":"📱"} Enviar por ${canal==="whatsapp"?"WhatsApp":"SMS"}${totalItems>0 ? ` (${totalItems})` : ""}`}
        </button>
      </div>
    </div>
  );
}

// ─── APP PRINCIPAL ────────────────────────────────
function H19() {
  const [mode, setMode] = useState(null);
  const [pinInput, setPinInput] = useState("");
  const [pinError, setPinError] = useState(false);
  const [rondaId, setRondaId] = useState(null);
  const [spectatorInput, setSpectatorInput] = useState("");
  const [showSplash, setShowSplash] = useState(true);
  const [splashPhase, setSplashPhase] = useState(0);
  const [activeTorneoConfig, setActiveTorneoConfig] = useState(null);
  const [torneoIsAdmin, setTorneoIsAdmin] = useState(false);
  const [savedTorneoAdmin, setSavedTorneoAdmin] = useState(null);
  const [barOpen, setBarOpen] = useState(false);
  // Fase 1: uid anónimo de Firebase — disponible para sesiones en Fase 2+
  const [anonUid, setAnonUid] = useState(null);
  // Fase 4: jugador autenticado con NIP
  const [activeJugador, setActiveJugador] = useState(null);
  // Fase 4: config de salida grupal lanzada por jugador (para AdminApp)
  const [salidaGrupalConfig, setSalidaGrupalConfig] = useState(null);
  // Torneos en curso (para panel admin)
  const [torneosEnCurso, setTorneosEnCurso] = useState([]);
  const [solicitudesReset, setSolicitudesReset] = useState([]);

  useEffect(() => {
    const unsub = onValue(clubRef("solicitudes_reset"), snap => {
      if (!snap.exists()) { setSolicitudesReset([]); return; }
      const data = snap.val();
      const lista = Object.values(data)
        .filter(s => s.status === "pendiente")
        .sort((a,b) => (b.creadoAt||0) - (a.creadoAt||0));
      setSolicitudesReset(lista);
    });
    return () => unsub();
  }, []);

  const atenderSolicitudReset = async (sol) => {
    // Marcar como atendida en Firebase
    await set(clubRef(`solicitudes_reset/${sol.id}/status`), "atendida").catch(()=>{});
    await set(ref(db, `solicitudes_reset/${sol.id}/status`), "atendida").catch(()=>{});
  };

  useEffect(() => {
    // Escuchar cambios de auth; si el login anónimo aún no completó al montar
    // este componente, onAuthStateChanged lo captura cuando esté listo.
    const unsub = onAuthStateChanged(auth, (user) => {
      if (user) setAnonUid(user.uid);
    });
    // Fase 2: inicializar nodo del club si no existe (silencioso, en background)
    initClubH19();
    return () => unsub();
  }, []);

  useEffect(() => {
    try {
      const saved = localStorage.getItem("h19-torneo-admin");
      if (saved) setSavedTorneoAdmin(JSON.parse(saved));
    } catch(e) {}
  }, []);

  // Escuchar torneos en curso desde Firebase
  useEffect(() => {
    const unsub = onValue(ref(db, "torneos"), snap => {
      if (!snap.exists()) { setTorneosEnCurso([]); return; }
      const data = snap.val();
      const lista = Object.entries(data)
        .filter(([,t]) => t.status === "en_juego")
        .map(([id, t]) => ({ id, ...t }))
        .sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
      setTorneosEnCurso(lista);
    });
    return () => unsub();
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const rid = params.get("ronda");
    const tid = params.get("torneo");
    const agid = params.get("admingrupo");
    if (rid) { setRondaId(rid); setMode("spectator"); setShowSplash(false); return; }
    if (tid) { setRondaId(tid); setMode("torneo-spectator"); setShowSplash(false); return; }
    if (agid) {
      // Admin general entrando a un grupo específico
      try {
        const tc = JSON.parse(localStorage.getItem("h19-admin-grupo-override") || "null");
        if (tc && tc.grupoId === agid) {
          setActiveTorneoConfig(tc);
          setMode("torneo-admin");
          setShowSplash(false);
          return;
        }
      } catch(e) {}
    }
    else setMode("home");
    // Splash animation sequence
    setTimeout(() => setSplashPhase(1), 600);
    setTimeout(() => setSplashPhase(2), 2800);
    setTimeout(() => setShowSplash(false), 3600);
  }, []);

  const appStyle = { fontSize:14, fontFamily:"-apple-system,sans-serif", color:D.text, background:D.bg, minHeight:"100vh", maxWidth:420, margin:"0 auto" };

  // ── SPLASH SCREEN ──
  if (showSplash) {
    return <SplashScreen phase={splashPhase} appStyle={appStyle} />;
  }

  const BarBtn = () => (
    <button onClick={() => setBarOpen(true)} style={{ position:"fixed", bottom:20, right:16, zIndex:9999, background:"linear-gradient(135deg,#5C4200,#8B6914)", color:"#D4A843", border:"none", borderRadius:28, padding:"10px 18px", fontSize:14, fontWeight:800, cursor:"pointer", boxShadow:"0 4px 16px rgba(0,0,0,0.6)", letterSpacing:1 }}>🍹 BAR</button>
  );

  if (barOpen) return <BarView onExit={() => setBarOpen(false)} appStyle={appStyle} />;

  if (mode === "spectator" && rondaId) return <SpectatorView rondaId={rondaId} />;

  if (mode === "home") {
    return (
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:12 }}>
        <div style={{ fontSize:64, fontWeight:900, letterSpacing:-3, color:D.gold }}>H19</div>
        <div style={{ fontSize:18, color:D.textSub, letterSpacing:3, textTransform:"uppercase", marginBottom:8 }}>Chacales Team</div>
        {savedTorneoAdmin && (
          <div style={{ width:"100%", background:"#E8F5E9", border:`1px solid ${D.success}`, borderRadius:12, padding:"12px 14px", marginBottom:4 }}>
            <div style={{ fontSize:12, fontWeight:700, color:D.success, marginBottom:6 }}>🏆 Torneo activo: {savedTorneoAdmin.nombre}</div>
            <div style={{ display:"flex", gap:6 }}>
              <button onClick={() => setMode("pin-torneo-ver")}
                style={{ flex:1, padding:"8px", border:"none", borderRadius:8, background:D.success, color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                👁️ Ver torneo
              </button>
              <button onClick={() => setMode("pin-torneo-codigos")}
                style={{ flex:1, padding:"8px", border:`1px solid ${D.success}`, borderRadius:8, background:"transparent", color:D.success, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                🔑 Ver códigos
              </button>
            </div>
          </div>
        )}
        {/* Jugador */}
        <Btn onClick={() => setMode("jugador-login")} style={{ background:`linear-gradient(135deg,#1A1A2E,#16213E)`, border:`1px solid ${D.gold}44` }}>🔑 Entrar como jugador</Btn>
        <Btn outline onClick={() => setMode("jugador-registro")}>📝 Registrarse como jugador nuevo</Btn>
        <Btn outline onClick={() => setMode("torneo-unirse")}>🔗 Entrar con código de grupo</Btn>
        <div style={{ width:"100%", borderTop:`1px solid ${D.border}`, margin:"4px 0" }} />
        {/* Admin — un solo botón */}
        <Btn onClick={() => setMode("pin-admin-panel")} style={{ background:`linear-gradient(135deg,#2C1810,#4A2C1A)`, border:`1px solid #8B6914` }}>🛠️ Administrador</Btn>
        <div style={{ width:"100%", borderTop:`1px solid ${D.border}`, margin:"4px 0" }} />
        <Btn outline onClick={() => setMode("spectator-input")}>👀 Ver ronda en vivo</Btn>
        <Btn outline onClick={() => setMode("torneo-spectator-input")}>🏆 Ver torneo en vivo</Btn>
        <div style={{ width:"100%", borderTop:`1px solid ${D.border}`, margin:"4px 0" }} />
        <Btn outline onClick={() => setMode("estadisticas")}>📈 Estadísticas de jugadores</Btn>
        <Btn outline onClick={() => setMode("whs")}>🏌️ Handicap WHS (Fase 1)</Btn>
        <div style={{ width:"100%", borderTop:`1px solid ${D.border}`, margin:"4px 0" }} />
        <button onClick={() => setBarOpen(true)} style={{ width:"100%", padding:"14px", border:"none", borderRadius:14, background:"linear-gradient(135deg,#5C4200,#8B6914)", color:"#D4A843", fontSize:16, fontWeight:800, cursor:"pointer", letterSpacing:2 }}>🍹 BAR</button>
      </div>
    );
  }

  if (mode === "pin-torneo") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:8 }}>PIN de administrador</div>
        <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)} placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:14, border:`1px solid ${pinError?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:22, textAlign:"center", letterSpacing:8, fontWeight:700 }} />
        {pinError && <div style={{ color:D.danger, fontSize:13 }}>PIN incorrecto</div>}
        <Btn onClick={() => { if (pinInput===ADMIN_PIN) { setMode("torneo-menu"); setPinError(false); } else setPinError(true); }}>Entrar</Btn>
        <button onClick={() => { setMode("home"); setPinInput(""); setPinError(false); }} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "pin-torneo-ver") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:4, textAlign:"center", fontWeight:700 }}>Panel Admin General</div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:8 }}>{savedTorneoAdmin?.nombre}</div>
        <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)} placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:14, border:`1px solid ${pinError?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:22, textAlign:"center", letterSpacing:8, fontWeight:700 }} />
        {pinError && <div style={{ color:D.danger, fontSize:13 }}>PIN incorrecto</div>}
        <Btn onClick={() => { if (pinInput===ADMIN_PIN) { setRondaId(savedTorneoAdmin.torneoId); setTorneoIsAdmin(true); setMode("torneo-spectator"); setPinError(false); setPinInput(""); } else setPinError(true); }}>Ver torneo</Btn>
        <button onClick={() => { setMode("home"); setPinInput(""); setPinError(false); }} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "pin-torneo-codigos") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:4, textAlign:"center", fontWeight:700 }}>Ver códigos del torneo</div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:8 }}>{savedTorneoAdmin?.nombre}</div>
        <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)} placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:14, border:`1px solid ${pinError?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:22, textAlign:"center", letterSpacing:8, fontWeight:700 }} />
        {pinError && <div style={{ color:D.danger, fontSize:13 }}>PIN incorrecto</div>}
        <Btn onClick={() => { if (pinInput===ADMIN_PIN) { setMode("torneo-codigos"); setPinError(false); setPinInput(""); } else setPinError(true); }}>Ver códigos</Btn>
        <button onClick={() => { setMode("home"); setPinInput(""); setPinError(false); }} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "torneo-codigos" && savedTorneoAdmin) return (
    <>
      <TorneoCodigosView torneoAdmin={savedTorneoAdmin} onExit={() => setMode("home")} appStyle={appStyle} />
      <BarBtn />
    </>
  );

  if (mode === "torneo-menu") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:16 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:8, textAlign:"center" }}>Modo Varias Salidas</div>
        <Btn onClick={() => setMode("torneo-crear")} style={{ background:`linear-gradient(135deg,#1A5C24,#2E7D32)` }}>🆕 Crear nuevo torneo</Btn>
        <Btn outline onClick={() => setMode("torneo-unirse")}>🔗 Unirse a torneo existente</Btn>
        <button onClick={() => setMode("home")} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "torneo-crear") return <TorneoCrear
    onExit={(td) => { if (td?.torneoId) setSavedTorneoAdmin(td); setMode("home"); }}
    onIniciarGrupo={(tc) => { setActiveTorneoConfig(tc); setSavedTorneoAdmin(tc); setMode("torneo-admin"); }}
    appStyle={appStyle} />;
  if (mode === "whs") return <HandicapWHSScreen onExit={() => setMode("home")} appStyle={appStyle} />;
  if (mode === "estadisticas") return <EstadisticasScreen onExit={() => setMode("home")} appStyle={appStyle} />;
  if (mode === "torneo-unirse") return <TorneoUnirse onExit={() => setMode("home")} appStyle={appStyle} />;
  if (mode === "torneo-admin") return <AdminApp onExit={() => setMode("home")} torneoConfig={activeTorneoConfig} />;

  if (mode === "torneo-spectator-input") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:8, textAlign:"center" }}>Ingresa el código del torneo</div>
        <input value={spectatorInput} onChange={e => setSpectatorInput(e.target.value.toUpperCase())} placeholder="Código torneo" maxLength={10}
          style={{ width:"100%", padding:14, border:`1px solid ${D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:20, textAlign:"center", letterSpacing:4, fontWeight:700 }} />
        <Btn onClick={() => { if (spectatorInput.trim()) { setRondaId(spectatorInput.trim()); setTorneoIsAdmin(false); setMode("torneo-spectator"); } }}>Ver torneo</Btn>
        <button onClick={() => setMode("home")} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "torneo-spectator" && rondaId) return (
    <>
      <ErrorBoundary><TorneoSpectator torneoId={rondaId} appStyle={appStyle} isAdmin={torneoIsAdmin} /></ErrorBoundary>
      <BarBtn />
    </>
  );

  // ── PIN único para todo el panel admin ──────────────────────────────────
  if (mode === "pin-admin-panel") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:15, fontWeight:700, color:D.text, marginBottom:4 }}>Panel de Administrador</div>
        <div style={{ fontSize:13, color:D.textSub, marginBottom:8 }}>Ingresa tu PIN</div>
        <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)}
          onKeyDown={e => { if (e.key==="Enter" && pinInput===ADMIN_PIN) { setMode("admin-panel"); setPinError(false); setPinInput(""); } }}
          placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:14, border:`1px solid ${pinError?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:22, textAlign:"center", letterSpacing:8, fontWeight:700 }} />
        {pinError && <div style={{ color:D.danger, fontSize:13 }}>PIN incorrecto</div>}
        <Btn onClick={() => { if (pinInput===ADMIN_PIN) { setMode("admin-panel"); setPinError(false); setPinInput(""); } else setPinError(true); }}>Entrar</Btn>
        <button onClick={() => { setMode("home"); setPinInput(""); setPinError(false); }} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  // ── PANEL ADMIN GENERAL ───────────────────────────────────────────────────
  if (mode === "admin-panel") {
    return (
      <>
      <div style={{ ...appStyle, minHeight:"100vh", padding:"0 0 32px" }}>
        {/* Header */}
        <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 20px 14px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div>
            <div style={{ fontSize:28, fontWeight:900, color:D.gold, letterSpacing:-1 }}>H19</div>
            <div style={{ fontSize:11, color:D.textSub, letterSpacing:2, textTransform:"uppercase" }}>Panel Administrador</div>
          </div>
          <button onClick={() => setMode("home")} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"6px 12px", cursor:"pointer" }}>Salir</button>
        </div>

        <div style={{ padding:"16px 16px" }}>
          {/* Torneos en curso */}
          {torneosEnCurso.length > 0 && (
            <div style={{ marginBottom:16 }}>
              <div style={{ fontSize:11, fontWeight:700, color:D.textSub, letterSpacing:1, textTransform:"uppercase", marginBottom:8 }}>🟢 Torneos en curso</div>
              {torneosEnCurso.map(t => {
                const grupos = t.gruposConfig || [];
                const nGrupos = Array.isArray(grupos) ? grupos.length : Object.keys(grupos).length;
                return (
                  <div key={t.id} style={{ background:D.surface, border:`1px solid #4CAF5055`, borderRadius:14, padding:"14px 16px", marginBottom:8 }}>
                    <div style={{ display:"flex", alignItems:"flex-start", justifyContent:"space-between", marginBottom:8 }}>
                      <div>
                        <div style={{ fontSize:15, fontWeight:800, color:D.text }}>{t.nombre}</div>
                        <div style={{ fontSize:12, color:D.textSub, marginTop:2 }}>{CAMPOS[t.campo]?.nombre||t.campo} · {t.nHoles} hoyos · {nGrupos} grupos</div>
                      </div>
                      <div style={{ fontSize:10, fontWeight:700, color:"#4CAF50", background:"#4CAF5022", padding:"3px 8px", borderRadius:20 }}>EN CURSO</div>
                    </div>
                    <div style={{ display:"flex", gap:8 }}>
                      <button onClick={() => { setRondaId(t.id); setTorneoIsAdmin(true); setMode("torneo-spectator"); }}
                        style={{ flex:1, padding:"9px 8px", border:"none", borderRadius:8, background:"#4CAF50", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                        👁️ Ver torneo
                      </button>
                      <button onClick={() => { setSavedTorneoAdmin(t); setMode("pin-torneo-codigos"); }}
                        style={{ flex:1, padding:"9px 8px", border:`1px solid #4CAF50`, borderRadius:8, background:"transparent", color:"#4CAF50", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                        🔑 Códigos
                      </button>
                      <button onClick={async () => {
                        if (!window.confirm(`¿Eliminar torneo "${t.nombre}"? Esta acción no se puede deshacer.`)) return;
                        try {
                          await remove(ref(db, `torneos/${t.id}`));
                          // Limpiar códigos de grupo
                          if (t.gruposConfig) {
                            const gs = Array.isArray(t.gruposConfig) ? t.gruposConfig : Object.values(t.gruposConfig);
                            for (const g of gs) { if (g.id) await remove(ref(db, `codigosGrupo/${g.id}`)).catch(()=>{}); }
                          }
                          if (savedTorneoAdmin?.torneoId === t.id) setSavedTorneoAdmin(null);
                        } catch(e) { alert("Error al eliminar: " + e.message); }
                      }} style={{ padding:"9px 10px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:13, cursor:"pointer" }}>
                        🗑️
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Torneo guardado en local */}
          {savedTorneoAdmin && !torneosEnCurso.find(t => t.id === savedTorneoAdmin.torneoId) && (
            <div style={{ background:D.surface, border:`1px solid ${D.gold}55`, borderRadius:14, padding:"14px 16px", marginBottom:16 }}>
              <div style={{ fontSize:11, fontWeight:700, color:D.gold, marginBottom:6 }}>🏆 Torneo activo (local)</div>
              <div style={{ fontSize:14, fontWeight:700, marginBottom:8 }}>{savedTorneoAdmin.nombre}</div>
              <div style={{ display:"flex", gap:8 }}>
                <button onClick={() => setMode("pin-torneo-ver")}
                  style={{ flex:1, padding:"9px", border:"none", borderRadius:8, background:D.gold, color:"#000", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  👁️ Ver torneo
                </button>
                <button onClick={() => setMode("pin-torneo-codigos")}
                  style={{ flex:1, padding:"9px", border:`1px solid ${D.gold}`, borderRadius:8, background:"transparent", color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  🔑 Códigos
                </button>
                <button onClick={async () => {
                  if (!window.confirm(`¿Eliminar torneo "${savedTorneoAdmin.nombre}"? Esta acción no se puede deshacer.`)) return;
                  try {
                    const tid = savedTorneoAdmin.torneoId;
                    await remove(ref(db, `torneos/${tid}`));
                    // Limpiar códigos de grupo
                    const snap = await get(ref(db, `torneos/${tid}/gruposConfig`)).catch(()=>null);
                    if (snap?.exists()) {
                      const gs = snap.val();
                      const arr = Array.isArray(gs) ? gs : Object.values(gs);
                      for (const g of arr) { if (g.id) await remove(ref(db, `codigosGrupo/${g.id}`)).catch(()=>{}); }
                    }
                    setSavedTorneoAdmin(null);
                  } catch(e) { alert("Error al eliminar: " + e.message); }
                }} style={{ padding:"9px 10px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:13, cursor:"pointer" }}>
                  🗑️
                </button>
              </div>
            </div>
          )}

          {/* Solicitudes de reset de NIP */}
          {solicitudesReset.length > 0 && (
            <div style={{ marginBottom:16 }}>
              <div style={{ fontSize:11, fontWeight:700, color:D.danger, letterSpacing:1, textTransform:"uppercase", marginBottom:8 }}>🔑 Solicitudes de NIP ({solicitudesReset.length})</div>
              {solicitudesReset.map(sol => (
                <div key={sol.id} style={{ background:D.surface, border:`1px solid ${D.danger}55`, borderRadius:14, padding:"12px 14px", marginBottom:8, display:"flex", alignItems:"center", gap:10, flexWrap:"wrap" }}>
                  <div style={{ flex:1, minWidth:0 }}>
                    <div style={{ fontSize:14, fontWeight:700, color:D.text }}>{sol.nombre}</div>
                    <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
                      {sol.jugadorId ? `ID: ${fmtPlayerId(sol.jugadorId)}` : "Sin ID"} · {new Date(sol.creadoAt).toLocaleString("es-MX",{dateStyle:"short",timeStyle:"short"})}
                    </div>
                    <div style={{ fontSize:11, color:D.gold, marginTop:2 }}>Asigna un NIP temporal desde el Directorio de jugadores</div>
                  </div>
                  <button
                    onClick={() => atenderSolicitudReset(sol)}
                    style={{ padding:"7px 12px", border:"none", borderRadius:8, background:"#4CAF50", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap" }}>
                    ✓ Atendida
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* Acciones rápidas */}
          <div style={{ fontSize:11, fontWeight:700, color:D.textSub, letterSpacing:1, textTransform:"uppercase", marginBottom:10 }}>Acciones</div>
          <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
            <button onClick={() => setMode("admin")}
              style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid ${D.gold}44`, borderRadius:16, background:`linear-gradient(135deg,${D.gold}18,${D.gold}08)`, cursor:"pointer", textAlign:"left" }}>
              <div style={{ fontSize:32, lineHeight:1 }}>⛳</div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:16, fontWeight:800, color:D.gold }}>Salida única</div>
                <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Ronda para un grupo de jugadores</div>
              </div>
              <div style={{ fontSize:18, color:D.gold, opacity:0.6 }}>›</div>
            </button>

            <button onClick={() => setMode("torneo-menu")}
              style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #4CAF5044`, borderRadius:16, background:`linear-gradient(135deg,#4CAF5018,#4CAF5008)`, cursor:"pointer", textAlign:"left" }}>
              <div style={{ fontSize:32, lineHeight:1 }}>🏆</div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:16, fontWeight:800, color:"#4CAF50" }}>Crear torneo</div>
                <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Múltiples grupos con códigos</div>
              </div>
              <div style={{ fontSize:18, color:"#4CAF50", opacity:0.6 }}>›</div>
            </button>

            <button onClick={() => setMode("admin")}
              style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #2196F344`, borderRadius:16, background:`linear-gradient(135deg,#2196F318,#2196F308)`, cursor:"pointer", textAlign:"left" }}>
              <div style={{ fontSize:32, lineHeight:1 }}>👥</div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:16, fontWeight:800, color:"#2196F3" }}>Directorio y grupos</div>
                <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Jugadores, handicaps, grupos del club</div>
              </div>
              <div style={{ fontSize:18, color:"#2196F3", opacity:0.6 }}>›</div>
            </button>

            <button onClick={() => setMode("estadisticas")}
              style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid ${D.border}`, borderRadius:16, background:"transparent", cursor:"pointer", textAlign:"left" }}>
              <div style={{ fontSize:32, lineHeight:1 }}>📈</div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:16, fontWeight:800, color:D.text }}>Estadísticas</div>
                <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Historial de rondas y torneos</div>
              </div>
              <div style={{ fontSize:18, color:D.textSub, opacity:0.6 }}>›</div>
            </button>

            <button onClick={() => setMode("admin-anuncios")}
              style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #FF980044`, borderRadius:16, background:`linear-gradient(135deg,#FF980018,#FF980008)`, cursor:"pointer", textAlign:"left" }}>
              <div style={{ fontSize:32, lineHeight:1 }}>📢</div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:16, fontWeight:800, color:"#FF9800" }}>Anuncios</div>
                <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Enviar noticias y avisos a los jugadores</div>
              </div>
              <div style={{ fontSize:18, color:"#FF9800", opacity:0.6 }}>›</div>
            </button>
          </div>
        </div>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "admin-anuncios") return (
    <>
      <AdminAnunciosPanel appStyle={appStyle} onExit={() => setMode("admin-panel")} />
      <BarBtn />
    </>
  );

  if (mode === "pin") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:8 }}>Ingresa tu PIN de administrador</div>
        <input type="password" value={pinInput} onChange={e => setPinInput(e.target.value)} placeholder="PIN" maxLength={6}
          style={{ width:"100%", padding:14, border:`1px solid ${pinError?D.danger:D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:22, textAlign:"center", letterSpacing:8, fontWeight:700 }} />
        {pinError && <div style={{ color:D.danger, fontSize:13 }}>PIN incorrecto</div>}
        <Btn onClick={() => { if (pinInput===ADMIN_PIN) { setMode("admin"); setPinError(false); } else setPinError(true); }}>Entrar</Btn>
        <button onClick={() => { setMode("home"); setPinInput(""); setPinError(false); }} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "spectator-input") {
    return (
      <>
      <div style={{ ...appStyle, display:"flex", flexDirection:"column", alignItems:"center", justifyContent:"center", padding:24, gap:14 }}>
        <div style={{ fontSize:40, fontWeight:900, color:D.gold }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginBottom:8, textAlign:"center" }}>Ingresa el código de ronda</div>
        <input value={spectatorInput} onChange={e => setSpectatorInput(e.target.value.toUpperCase())} placeholder="Código" maxLength={8}
          style={{ width:"100%", padding:14, border:`1px solid ${D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:20, textAlign:"center", letterSpacing:4, fontWeight:700 }} />
        <Btn onClick={() => { if (spectatorInput.trim()) { setRondaId(spectatorInput.trim()); setMode("spectator"); } }}>Ver ronda</Btn>
        <button onClick={() => setMode("home")} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
      <BarBtn />
      </>
    );
  }

  if (mode === "admin") return (
    <>
      <AdminApp onExit={() => setMode("home")} />
      <button onClick={() => setBarOpen(true)} style={{ position:"fixed", bottom:20, right:16, zIndex:9999, background:"linear-gradient(135deg,#5C4200,#8B6914)", color:"#D4A843", border:"none", borderRadius:28, padding:"10px 18px", fontSize:14, fontWeight:800, cursor:"pointer", boxShadow:"0 4px 16px rgba(0,0,0,0.6)", letterSpacing:1 }}>🍹 BAR</button>
    </>
  );

  // ── Fase 4: login por NIP de jugador ──────────────────────────────────────
  if (mode === "jugador-login") {
    return <JugadorLoginScreen appStyle={appStyle} onExit={() => setMode("home")}
      onSuccess={(jugador) => { setMode("jugador-home"); setPinInput(""); setPinError(false); setActiveJugador(jugador); }} />;
  }

  if (mode === "jugador-registro") {
    return <JugadorRegistroScreen appStyle={appStyle} onExit={() => setMode("home")}
      onSuccess={(jugador) => { setMode("jugador-home"); setActiveJugador(jugador); }} />;
  }

  if (mode === "jugador-ronda" && activeJugador) {
    return <JugadorRondaScreen
      jugador={activeJugador}
      appStyle={appStyle}
      onTerminada={() => setMode("jugador-home")}
      onCancelar={() => setMode("jugador-home")}
    />;
  }

  if (mode === "jugador-home" && activeJugador) {
    return <JugadorHomeScreen jugador={activeJugador} appStyle={appStyle}
      onExit={() => { setMode("home"); setActiveJugador(null); }}
      onCrearTorneo={() => setMode("jugador-torneo-crear")}
      onIniciarRonda={() => setMode("jugador-ronda")}
      onSalidaGrupal={() => setMode("jugador-salida-grupal")}
      onEntrarCodigo={() => setMode("jugador-codigo-grupo")}
      onVerTorneo={() => setMode("jugador-ver-torneo")}
      onVerCodigos={() => setMode("jugador-ver-codigos")} />;
  }

  if (mode === "jugador-codigo-grupo" && activeJugador) {
    return <TorneoUnirse appStyle={appStyle} onExit={() => setMode("jugador-home")} />;
  }

  if (mode === "jugador-ver-torneo" && activeJugador) {
    const td = (() => { try { return JSON.parse(localStorage.getItem("h19-jugador-torneo")||"null"); } catch(e) { return null; } })();
    if (!td) { setMode("jugador-home"); return null; }
    return <TorneoSpectator torneoId={td.torneoId} appStyle={appStyle} isAdmin={false} canClose={true} onExit={() => setMode("jugador-home")} />;
  }

  if (mode === "jugador-ver-codigos" && activeJugador) {
    const td = (() => { try { return JSON.parse(localStorage.getItem("h19-jugador-torneo")||"null"); } catch(e) { return null; } })();
    if (!td) { setMode("jugador-home"); return null; }
    return <TorneoCodigosView torneoAdmin={td} appStyle={appStyle} onExit={() => setMode("jugador-home")} />;
  }

  if (mode === "jugador-salida-grupal" && activeJugador) {
    return <JugadorSalidaGrupalScreen jugador={activeJugador} appStyle={appStyle}
      onVolver={() => setMode("jugador-home")}
      onIniciarSalida={(cfg) => { setSalidaGrupalConfig(cfg); setMode("jugador-salida-admin"); }} />;
  }

  if (mode === "jugador-salida-admin" && salidaGrupalConfig) {
    return (
      <AdminApp
        onExit={() => { setSalidaGrupalConfig(null); setMode("jugador-home"); }}
        torneoConfig={salidaGrupalConfig}
      />
    );
  }

  if (mode === "jugador-torneo-crear" && activeJugador) {
    return <TorneoCrear appStyle={appStyle}
      jugadorOrganizador={activeJugador}
      onExit={() => setMode("jugador-home")}
      onIniciarGrupo={() => setMode("jugador-codigo-grupo")} />;
  }

  return null;
}

// ─── REGISTRO JUGADOR NUEVO ────────────────────────────────────────────────

// Convierte NIP numérico en contraseña válida para Firebase (mín 6 chars)
function nipToFirebasePass(nip, playerId) {
  // Paddeamos con el id para llegar a 6+ chars; el jugador solo escribe el NIP
  return `${nip}_h19_${playerId}`;
}

function JugadorRegistroScreen({ appStyle, onExit, onSuccess }) {
  const [nombre, setNombre]       = React.useState("");
  const [nip, setNip]             = React.useState("");
  const [nip2, setNip2]           = React.useState("");
  const [email, setEmail]         = React.useState("");
  const [tel, setTel]             = React.useState("");
  const [fechaNac, setFechaNac]   = React.useState("");
  const [saving, setSaving]       = React.useState(false);
  const [error, setError]         = React.useState("");

  const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:15, padding:"12px 14px", width:"100%", boxSizing:"border-box" };

  const handleRegistro = async () => {
    setError("");
    if (!nombre.trim()) return setError("El nombre es obligatorio.");
    if (nip.length < 4) return setError("El NIP debe tener al menos 4 dígitos.");
    if (nip !== nip2) return setError("Los NIPs no coinciden.");
    const emailTrim = email.trim();
    if (emailTrim && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) return setError("El correo electrónico no es válido.");
    setSaving(true);
    try {
      // Leer directorio actual
      const snap = await get(clubRef("directorio"));
      const dir = snap.exists() ? snap.val() : {};
      const players = Array.isArray(dir.players) ? dir.players : [];

      // Verificar que el nombre no esté tomado
      if (players.some(p => p.name.trim().toLowerCase() === nombre.trim().toLowerCase())) {
        setError("Ya existe un jugador con ese nombre. Si ya estás registrado, usa 'Entrar como jugador'.");
        setSaving(false); return;
      }

      // Verificar que el email no esté tomado (si se proporcionó)
      if (emailTrim && players.some(p => p.email && p.email.toLowerCase() === emailTrim.toLowerCase())) {
        setError("Este correo ya está registrado. Si ya tienes cuenta, usa 'Entrar como jugador'.");
        setSaving(false); return;
      }

      // Generar ID consecutivo
      const maxId = players.reduce((max, p) => Math.max(max, parsePlayerId(p.id) || 0), 0);
      const newId = maxId + 1;
      const nipHash = await hashNIP(nip, CLUB_H19_ID, newId);

      // Si tiene email, crear cuenta en Firebase Auth
      let firebaseUid = null;
      if (emailTrim) {
        try {
          const cred = await createUserWithEmailAndPassword(auth, emailTrim, nipToFirebasePass(nip, newId));
          firebaseUid = cred.user.uid;
        } catch(fbErr) {
          if (fbErr.code === "auth/email-already-in-use") {
            setError("Este correo ya tiene una cuenta. Usa 'Entrar como jugador' o recupera tu NIP.");
          } else {
            setError("Error al crear cuenta con email: " + (fbErr.message || fbErr.code));
          }
          setSaving(false); return;
        }
      }

      const nuevoJugador = {
        id: newId,
        name: nombre.trim(),
        email: emailTrim,
        tel: tel.trim(),
        fechaNac: fechaNac || "",
        hc: 0,
        whs: 0,
        nipHash,
        ...(firebaseUid ? { firebaseUid } : {}),
        estado: "activo",
        registradoPor: "self",
        creadoAt: Date.now(),
      };

      players.push(nuevoJugador);
      await set(clubRef("directorio"), { ...dir, players });
      try { await set(ref(db, "directorio"), { ...dir, players }); } catch(_) {}

      onSuccess(nuevoJugador);
    } catch(e) {
      setError("Error al registrar. Intenta de nuevo.");
    }
    setSaving(false);
  };

  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", padding:24, gap:14, minHeight:"100vh" }}>
      <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:4 }}>
        <button onClick={onExit} style={{ border:"none", background:"transparent", color:D.gold, fontSize:22, cursor:"pointer", padding:0 }}>‹</button>
        <div style={{ fontSize:20, fontWeight:800, color:D.gold }}>Registro de jugador</div>
      </div>
      <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>
        Crea tu cuenta para acceder a tu historial y rondas. El administrador del club asignará tu handicap.
      </div>

      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>Nombre completo *</div>
        <input style={inp} value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Tu nombre como aparecerá en el marcador" autoFocus />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>NIP (mínimo 4 dígitos) *</div>
        <input style={inp} type="password" inputMode="numeric" maxLength={6} value={nip}
          onChange={e => setNip(e.target.value.replace(/\D/g,""))} placeholder="••••" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>Confirmar NIP *</div>
        <input style={inp} type="password" inputMode="numeric" maxLength={6} value={nip2}
          onChange={e => setNip2(e.target.value.replace(/\D/g,""))} placeholder="••••" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>
          Correo electrónico <span style={{ color:D.gold }}>(opcional — permite recuperar NIP)</span>
        </div>
        <input style={inp} type="email" inputMode="email" value={email} onChange={e => setEmail(e.target.value)} placeholder="correo@ejemplo.com" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>Teléfono (opcional)</div>
        <input style={inp} type="tel" value={tel} onChange={e => setTel(e.target.value)} placeholder="+52 55 1234 5678" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:5, fontWeight:600 }}>Fecha de nacimiento (opcional)</div>
        <input style={{ ...inp, colorScheme:"dark" }} type="date" value={fechaNac} onChange={e => setFechaNac(e.target.value)} max={new Date().toISOString().split("T")[0]} />
        <div style={{ fontSize:11, color:D.textSub, marginTop:4 }}>Se usa para definir tee de salida según edad en algunos torneos.</div>
      </div>

      {error && <div style={{ color:D.danger, fontSize:13, fontWeight:600, padding:"8px 12px", background:`${D.danger}11`, borderRadius:8 }}>{error}</div>}

      <button onClick={handleRegistro} disabled={saving}
        style={{ width:"100%", padding:"15px", border:"none", borderRadius:14, background:saving?"#555":`linear-gradient(135deg,${D.gold},#B8860B)`, color:saving?"#999":"#000", fontSize:16, fontWeight:800, cursor:saving?"default":"pointer", marginTop:4 }}>
        {saving ? "Registrando…" : "✅ Crear cuenta"}
      </button>
      <div style={{ fontSize:11, color:D.textSub, textAlign:"center" }}>
        Tu NIP es personal. No lo compartas. Si registras tu correo, podrás recuperar tu NIP sin depender del administrador.
      </div>
    </div>
  );
}

// ─── FASE 4: LOGIN POR NIP ─────────────────────────────────────────────────

function JugadorLoginScreen({ appStyle, onExit, onSuccess }) {
  const [dir, setDir]           = React.useState([]);
  const [busqueda, setBusqueda] = React.useState("");
  const [selectedId, setSelectedId] = React.useState(null);
  const [nipInput, setNipInput] = React.useState("");
  const [error, setError]       = React.useState(null);
  const [loading, setLoading]   = React.useState(false);
  const [loadingDir, setLoadingDir] = React.useState(true);
  const [showSugerencias, setShowSugerencias] = React.useState(false);
  // Recuperación de NIP
  const [forgotMode, setForgotMode] = React.useState(false); // "email" | "admin" | false
  const [resetEmail, setResetEmail] = React.useState("");
  const [resetMsg, setResetMsg]     = React.useState(null); // {ok, texto}
  const [resetLoading, setResetLoading] = React.useState(false);
  const [solicitudEnviada, setSolicitudEnviada] = React.useState(false);
  const inputRef = React.useRef(null);

  React.useEffect(() => {
    get(clubRef("directorio")).then(snap => {
      if (snap.exists()) setDir(snap.val().players || []);
      setLoadingDir(false);
    }).catch(() => setLoadingDir(false));
  }, []);

  const handleLogin = async () => {
    if (!selectedId || nipInput.length < 4) return;
    setLoading(true); setError(null);
    try {
      const jugador = dir.find(p => p.id === selectedId);
      if (!jugador?.nipHash) {
        setError("Este jugador aún no tiene NIP asignado. Pide al admin que te asigne uno.");
        setLoading(false); return;
      }
      const hash = await hashNIP(nipInput, CLUB_H19_ID, selectedId);
      if (hash === jugador.nipHash) {
        // Si tiene pendingEmail, crear cuenta Firebase y vincular
        if (jugador.pendingEmail && !jugador.firebaseUid) {
          try {
            const cred = await createUserWithEmailAndPassword(auth, jugador.pendingEmail, nipToFirebasePass(nipInput, jugador.id));
            const firebaseUid = cred.user.uid;
            // Actualizar directorio
            const dirSnap = await get(clubRef("directorio"));
            if (dirSnap.exists()) {
              const dirData = dirSnap.val();
              const players = dirData.players || [];
              const idx = players.findIndex(p => p.id === selectedId);
              if (idx >= 0) {
                players[idx] = { ...players[idx], firebaseUid, pendingEmail: null };
                set(clubRef("directorio"), { ...dirData, players }).catch(()=>{});
                set(ref(db, "directorio"), { ...dirData, players }).catch(()=>{});
                jugador.firebaseUid = firebaseUid;
                jugador.pendingEmail = null;
              }
            }
          } catch(fbErr) {
            // Si ya existe la cuenta de Firebase, intentar login para obtener el UID
            if (fbErr.code === "auth/email-already-in-use") {
              try {
                const cred2 = await signInWithEmailAndPassword(auth, jugador.pendingEmail, nipToFirebasePass(nipInput, jugador.id));
                jugador.firebaseUid = cred2.user.uid;
              } catch(_) {}
            }
          }
        }
        onSuccess(jugador);
      } else {
        setError("NIP incorrecto. Intenta de nuevo.");
      }
    } catch(e) { setError("Error al verificar NIP"); }
    setLoading(false);
  };

  // Recuperar NIP por email (Firebase)
  const handleResetPorEmail = async () => {
    const emailTrim = resetEmail.trim();
    if (!emailTrim) { setResetMsg({ ok:false, texto:"Escribe tu correo electrónico." }); return; }
    setResetLoading(true); setResetMsg(null);
    try {
      await sendPasswordResetEmail(auth, emailTrim);
      setResetMsg({ ok:true, texto:"✅ Te enviamos un correo con instrucciones para restablecer tu NIP. Revisa tu bandeja (y la carpeta de spam)." });
    } catch(e) {
      if (e.code === "auth/user-not-found") {
        setResetMsg({ ok:false, texto:"No encontramos una cuenta con ese correo. ¿Registraste tu correo al crear tu cuenta?" });
      } else {
        setResetMsg({ ok:false, texto:"Error al enviar el correo. Verifica que sea correcto." });
      }
    }
    setResetLoading(false);
  };

  // Solicitar reset al admin
  const handleSolicitarAdmin = async () => {
    const jugador = selectedId ? dir.find(p => p.id === selectedId) : null;
    const nombre = jugador?.name || busqueda.trim();
    if (!nombre) { setResetMsg({ ok:false, texto:"Selecciona tu nombre primero." }); return; }
    setResetLoading(true); setResetMsg(null);
    try {
      const solicitudId = `sol_${Date.now()}`;
      const solicitud = {
        id: solicitudId,
        jugadorId: jugador?.id || null,
        nombre,
        tipo: "reset_nip",
        status: "pendiente",
        creadoAt: Date.now(),
      };
      await set(clubRef(`solicitudes_reset/${solicitudId}`), solicitud);
      try { await set(ref(db, `solicitudes_reset/${solicitudId}`), solicitud); } catch(_) {}
      setSolicitudEnviada(true);
      setResetMsg({ ok:true, texto:`✅ Solicitud enviada. El administrador verá tu petición y asignará un NIP temporal. Vuelve a intentar en unos minutos.` });
    } catch(e) {
      setResetMsg({ ok:false, texto:"Error al enviar la solicitud. Intenta de nuevo." });
    }
    setResetLoading(false);
  };

  const selected = dir.find(p => p.id === selectedId);

  // Sugerencias: jugadores que coincidan con lo escrito (solo con NIP)
  const sugerencias = busqueda.trim().length >= 1
    ? dir
        .filter(p => p.nipHash && p.name.toLowerCase().includes(busqueda.toLowerCase()))
        .sort((a,b) => a.name.localeCompare(b.name))
        .slice(0, 6)
    : [];

  const seleccionarJugador = (p) => {
    setSelectedId(p.id);
    setBusqueda(p.name);
    setShowSugerencias(false);
    setNipInput("");
    setError(null);
    setTimeout(() => document.getElementById("nip-input")?.focus(), 100);
  };

  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", minHeight:"100vh" }}>
      {/* Header */}
      <div style={{ background:`linear-gradient(135deg,#1A1200,#2A1E00)`, padding:"28px 20px 20px", textAlign:"center", borderBottom:`1px solid ${D.gold}33` }}>
        <div style={{ fontSize:44, fontWeight:900, color:D.gold, letterSpacing:2 }}>H19</div>
        <div style={{ fontSize:14, color:D.textSub, marginTop:4 }}>Ingresa tu nombre y NIP</div>
      </div>

      <div style={{ flex:1, padding:"24px 20px", display:"flex", flexDirection:"column", gap:20 }}>

        {loadingDir ? (
          <div style={{ textAlign:"center", color:D.textSub, padding:32 }}>Cargando jugadores…</div>
        ) : (<>

          {/* ── PASO 1: Buscar nombre ── */}
          <div>
            <div style={{ fontSize:12, color:D.textSub, fontWeight:700, marginBottom:8, textTransform:"uppercase", letterSpacing:1 }}>
              {selectedId ? "✓ Jugador seleccionado" : "Paso 1 — Escribe tu nombre"}
            </div>
            <div style={{ position:"relative" }}>
              <input
                ref={inputRef}
                value={busqueda}
                onChange={e => {
                  setBusqueda(e.target.value);
                  setSelectedId(null);
                  setShowSugerencias(true);
                  setError(null);
                }}
                onFocus={() => setShowSugerencias(true)}
                placeholder="Escribe tu nombre…"
                style={{
                  width:"100%", padding:"14px 16px", fontSize:16, fontWeight:600,
                  border:`2px solid ${selectedId ? D.gold : D.border}`,
                  borderRadius:14, background:D.surface, color:D.text,
                  boxSizing:"border-box", outline:"none",
                }}
              />
              {selectedId && (
                <div style={{ position:"absolute", right:14, top:"50%", transform:"translateY(-50%)", fontSize:18, color:D.gold }}>✓</div>
              )}
              {/* Lista de sugerencias */}
              {showSugerencias && sugerencias.length > 0 && (
                <div style={{
                  position:"absolute", top:"100%", left:0, right:0, zIndex:100,
                  background:D.surface, border:`1px solid ${D.gold}55`,
                  borderRadius:12, marginTop:4, boxShadow:"0 8px 24px rgba(0,0,0,0.3)",
                  overflow:"hidden",
                }}>
                  {sugerencias.map((p, i) => (
                    <div key={p.id}
                      onMouseDown={e => { e.preventDefault(); seleccionarJugador(p); }}
                      style={{
                        padding:"13px 16px", cursor:"pointer", fontSize:15, fontWeight:600,
                        borderBottom: i < sugerencias.length-1 ? `1px solid ${D.border}` : "none",
                        display:"flex", alignItems:"center", gap:10,
                        background:"transparent",
                      }}
                      onMouseEnter={e => e.currentTarget.style.background=D.goldDim}
                      onMouseLeave={e => e.currentTarget.style.background="transparent"}
                    >
                      <Avatar name={p.name} id={p.id} size={32} />
                      <div>
                        <div style={{ color:D.text }}>{p.name}</div>
                        <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc} · {fmtPlayerId(p.id)}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
              {showSugerencias && busqueda.trim().length >= 2 && sugerencias.length === 0 && !selectedId && (
                <div style={{ position:"absolute", top:"100%", left:0, right:0, zIndex:100, background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, marginTop:4, padding:"12px 16px", fontSize:13, color:D.textSub }}>
                  No se encontró ningún jugador con NIP. ¿Eres nuevo? <span style={{ color:D.gold, fontWeight:700 }}>Regístrate en la pantalla anterior.</span>
                </div>
              )}
            </div>
          </div>

          {/* ── PASO 2: NIP ── */}
          {selectedId && (
            <div>
              <div style={{ fontSize:12, color:D.textSub, fontWeight:700, marginBottom:8, textTransform:"uppercase", letterSpacing:1 }}>
                Paso 2 — NIP de {selected?.name}
              </div>
              <input
                id="nip-input"
                type="password"
                inputMode="numeric"
                maxLength={6}
                value={nipInput}
                onChange={e => { setNipInput(e.target.value.replace(/\D/g,"")); setError(null); }}
                onKeyDown={e => e.key==="Enter" && handleLogin()}
                placeholder="••••"
                autoFocus
                style={{
                  width:"100%", padding:"16px", fontSize:32, textAlign:"center",
                  letterSpacing:12, fontWeight:900,
                  border:`2px solid ${error ? D.danger : D.gold}55`,
                  borderRadius:14, background:D.surface, color:D.text,
                  boxSizing:"border-box", outline:"none",
                }}
              />
              {error && (
                <div style={{ color:D.danger, fontSize:13, textAlign:"center", fontWeight:600, marginTop:8 }}>{error}</div>
              )}
              <button
                onClick={handleLogin}
                disabled={loading || nipInput.length < 4}
                style={{
                  width:"100%", padding:"15px", marginTop:12, border:"none", borderRadius:14,
                  background: nipInput.length >= 4 ? `linear-gradient(135deg,${D.gold},#B8860B)` : D.surface,
                  color: nipInput.length >= 4 ? "#000" : D.textSub,
                  fontSize:16, fontWeight:800, cursor: nipInput.length >= 4 ? "pointer" : "default",
                  border: nipInput.length >= 4 ? "none" : `1px solid ${D.border}`,
                }}>
                {loading ? "Verificando…" : "Entrar →"}
              </button>
            </div>
          )}

          {/* Cambiar jugador / Olvidé mi NIP */}
          {!forgotMode && (
            <div style={{ display:"flex", flexDirection:"column", alignItems:"center", gap:6 }}>
              {selectedId && (
                <button onClick={() => { setSelectedId(null); setBusqueda(""); setNipInput(""); setError(null); inputRef.current?.focus(); }}
                  style={{ fontSize:12, color:D.textSub, background:"none", border:"none", cursor:"pointer", textAlign:"center" }}>
                  ¿No eres {selected?.name}? Cambiar jugador
                </button>
              )}
              <button onClick={() => { setForgotMode("menu"); setError(null); setResetMsg(null); setSolicitudEnviada(false); setResetEmail(""); }}
                style={{ fontSize:12, color:D.gold, background:"none", border:"none", cursor:"pointer", textAlign:"center", opacity:0.85 }}>
                ¿Olvidaste tu NIP?
              </button>
            </div>
          )}

          {/* Panel recuperación NIP */}
          {forgotMode && (
            <div style={{ background:D.surface, border:`1px solid ${D.gold}44`, borderRadius:14, padding:"16px", display:"flex", flexDirection:"column", gap:12 }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                <div style={{ fontWeight:700, color:D.gold, fontSize:14 }}>🔑 Recuperar NIP</div>
                <button onClick={() => { setForgotMode(false); setResetMsg(null); }}
                  style={{ background:"none", border:"none", color:D.textSub, cursor:"pointer", fontSize:18 }}>✕</button>
              </div>

              {forgotMode === "menu" && (
                <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
                  <div style={{ fontSize:13, color:D.textSub }}>¿Cómo quieres recuperar tu NIP?</div>
                  <button onClick={() => { setForgotMode("email"); setResetMsg(null); }}
                    style={{ padding:"12px 14px", border:`1px solid ${D.gold}55`, borderRadius:10, background:`${D.gold}11`, color:D.gold, fontSize:14, fontWeight:600, cursor:"pointer", textAlign:"left" }}>
                    📧 Por correo electrónico
                    <div style={{ fontSize:11, color:D.textSub, fontWeight:400, marginTop:2 }}>Te mandamos un link para restablecer tu NIP</div>
                  </button>
                  <button onClick={() => { setForgotMode("admin"); setResetMsg(null); }}
                    style={{ padding:"12px 14px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.text, fontSize:14, fontWeight:600, cursor:"pointer", textAlign:"left" }}>
                    👤 Pedir ayuda al administrador
                    <div style={{ fontSize:11, color:D.textSub, fontWeight:400, marginTop:2 }}>Si no registraste correo, el admin te asigna un NIP temporal</div>
                  </button>
                </div>
              )}

              {forgotMode === "email" && (
                <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
                  <div style={{ fontSize:13, color:D.textSub }}>Escribe el correo con el que te registraste:</div>
                  <input
                    type="email" inputMode="email"
                    value={resetEmail} onChange={e => { setResetEmail(e.target.value); setResetMsg(null); }}
                    placeholder="tucorreo@ejemplo.com"
                    style={{ padding:"12px 14px", border:`1px solid ${D.border}`, borderRadius:10, background:D.bg, color:D.text, fontSize:15, outline:"none", width:"100%", boxSizing:"border-box" }}
                  />
                  {resetMsg && (
                    <div style={{ fontSize:13, color: resetMsg.ok ? "#4CAF50" : D.danger, fontWeight:600, lineHeight:1.5 }}>{resetMsg.texto}</div>
                  )}
                  {!resetMsg?.ok && (
                    <button onClick={handleResetPorEmail} disabled={resetLoading}
                      style={{ padding:"12px", border:"none", borderRadius:10, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:14, fontWeight:700, cursor:"pointer" }}>
                      {resetLoading ? "Enviando…" : "Enviar correo de recuperación"}
                    </button>
                  )}
                  <button onClick={() => setForgotMode("menu")}
                    style={{ fontSize:12, color:D.textSub, background:"none", border:"none", cursor:"pointer", textAlign:"center" }}>
                    ← Volver
                  </button>
                </div>
              )}

              {forgotMode === "admin" && (
                <div style={{ display:"flex", flexDirection:"column", gap:10 }}>
                  <div style={{ fontSize:13, color:D.textSub, lineHeight:1.5 }}>
                    {selectedId
                      ? <>Enviaremos una solicitud al administrador para restablecer el NIP de <strong style={{ color:D.text }}>{selected?.name}</strong>.</>
                      : "Busca y selecciona tu nombre arriba, luego regresa aquí para enviar la solicitud."
                    }
                  </div>
                  {resetMsg && (
                    <div style={{ fontSize:13, color: resetMsg.ok ? "#4CAF50" : D.danger, fontWeight:600, lineHeight:1.5 }}>{resetMsg.texto}</div>
                  )}
                  {!solicitudEnviada && (
                    <button onClick={handleSolicitarAdmin} disabled={resetLoading || !selectedId}
                      style={{ padding:"12px", border:"none", borderRadius:10, background: selectedId ? `linear-gradient(135deg,#2C5F2E,#4A9E4E)` : D.surface, color: selectedId ? "#fff" : D.textSub, fontSize:14, fontWeight:700, cursor: selectedId ? "pointer" : "default" }}>
                      {resetLoading ? "Enviando…" : "📨 Enviar solicitud al administrador"}
                    </button>
                  )}
                  <button onClick={() => setForgotMode("menu")}
                    style={{ fontSize:12, color:D.textSub, background:"none", border:"none", cursor:"pointer", textAlign:"center" }}>
                    ← Volver
                  </button>
                </div>
              )}
            </div>
          )}

        </>)}
      </div>

      <div style={{ padding:"0 20px 32px", textAlign:"center" }}>
        <button onClick={onExit} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>← Volver al inicio</button>
      </div>
    </div>
  );
}

// ─── JUGADOR HOME SCREEN (expandido con Perfil, Grupos, Notificaciones) ───────

function JugadorPerfilEditor({ jugador, onSaved, onCancel }) {
  const [nombre, setNombre]       = React.useState(jugador.name || "");
  const [email, setEmail]         = React.useState(jugador.email || "");
  const [tel, setTel]             = React.useState(jugador.tel || "");
  const [fechaNac, setFechaNac]   = React.useState(jugador.fechaNac || "");
  const [saving, setSaving]       = React.useState(false);
  const [error, setError]         = React.useState("");
  const [emailMsg, setEmailMsg]   = React.useState(""); // aviso al vincular email

  const handleSave = async () => {
    if (!nombre.trim()) { setError("El nombre no puede estar vacío."); return; }
    const emailTrim = email.trim();
    if (emailTrim && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailTrim)) { setError("El correo no es válido."); return; }
    setSaving(true);
    try {
      const dirSnap = await get(clubRef("directorio"));
      if (dirSnap.exists()) {
        const dir = dirSnap.val();
        const players = dir.players || [];
        const idx = players.findIndex(p => p.id === jugador.id);
        if (idx >= 0) {
          const prev = players[idx];
          players[idx] = { ...prev, name: nombre.trim(), email: emailTrim, tel: tel.trim(), fechaNac: fechaNac || "" };

          // Si se agrega email nuevo (o lo cambió) y no tenía Firebase UID → crear cuenta Firebase
          const emailCambiado = emailTrim && emailTrim !== (prev.email||"");
          if (emailCambiado && !prev.firebaseUid) {
            try {
              // Necesitamos el NIP actual del jugador — no lo tenemos en texto plano.
              // Creamos la cuenta Firebase con el nipHash que ya existe no es posible.
              // En su lugar guardamos "pendingEmail" para que en el próximo login se vincule.
              players[idx].pendingEmail = emailTrim;
              setEmailMsg("📧 Tu correo fue guardado. La próxima vez que entres con tu NIP, se vinculará automáticamente para recuperación.");
            } catch(_) {}
          } else if (emailCambiado && prev.firebaseUid) {
            // Ya tiene uid, solo actualizamos el registro
            players[idx].email = emailTrim;
          }

          await set(clubRef("directorio"), { ...dir, players });
          await set(ref(db, "directorio"), { ...dir, players }).catch(()=>{});
        }
      }
      await set(clubRef(`jugadores/${jugador.id}`), {
        id: jugador.id, name: nombre.trim(), email: emailTrim,
        tel: tel.trim(), fechaNac: fechaNac || "",
        hc: jugador.hc, whs: jugador.whs || 0, updatedAt: Date.now()
      });
      onSaved({ ...jugador, name: nombre.trim(), email: emailTrim, tel: tel.trim(), fechaNac: fechaNac || "" });
    } catch(e) {
      setError("Error al guardar. Intenta de nuevo.");
    }
    setSaving(false);
  };

  const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:14, padding:"10px 12px", width:"100%", boxSizing:"border-box" };
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
      <div style={{ fontSize:13, color:D.textSub, marginBottom:4 }}>Puedes actualizar tu nombre, teléfono, correo y fecha de nacimiento. Tu ID y handicap no son editables aquí.</div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>Nombre</div>
        <input style={inp} value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Tu nombre" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>
          Correo electrónico <span style={{ color:D.gold }}>(para recuperar tu NIP)</span>
        </div>
        <input style={inp} value={email} onChange={e => { setEmail(e.target.value); setEmailMsg(""); }} placeholder="correo@ejemplo.com" type="email" />
        {emailMsg && <div style={{ fontSize:11, color:D.gold, marginTop:4 }}>{emailMsg}</div>}
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>Teléfono</div>
        <input style={inp} value={tel} onChange={e => setTel(e.target.value)} placeholder="+52 55 1234 5678" type="tel" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>Fecha de nacimiento <span style={{ fontWeight:400 }}>(opcional)</span></div>
        <input style={{ ...inp, colorScheme:"dark" }} type="date" value={fechaNac} onChange={e => setFechaNac(e.target.value)} max={new Date().toISOString().split("T")[0]} />
        <div style={{ fontSize:11, color:D.textSub, marginTop:3 }}>Se usa para tee de salida según edad.</div>
      </div>
      <div style={{ display:"flex", gap:10, flexDirection:"column", marginTop:4 }}>
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px", display:"flex", justifyContent:"space-between" }}>
          <span style={{ fontSize:13, color:D.textSub }}>ID Jugador</span>
          <span style={{ fontSize:13, color:D.text, fontWeight:600 }}>{fmtPlayerId(jugador.id)}</span>
        </div>
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px", display:"flex", justifyContent:"space-between" }}>
          <span style={{ fontSize:13, color:D.textSub }}>HC (Ventajas)</span>
          <span style={{ fontSize:13, color:D.gold, fontWeight:700 }}>{jugador.hc}</span>
        </div>
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px", display:"flex", justifyContent:"space-between" }}>
          <span style={{ fontSize:13, color:D.textSub }}>WHS</span>
          <span style={{ fontSize:13, color:D.text }}>{jugador.whs ?? "—"}</span>
        </div>
      </div>
      {error && <div style={{ color:"#e74c3c", fontSize:12 }}>{error}</div>}
      <div style={{ display:"flex", gap:10 }}>
        <button onClick={onCancel} style={{ flex:1, padding:"11px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:14, cursor:"pointer" }}>Cancelar</button>
        <button onClick={handleSave} disabled={saving} style={{ flex:2, padding:"11px", border:"none", borderRadius:10, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:14, fontWeight:700, cursor:"pointer" }}>
          {saving ? "Guardando…" : "💾 Guardar cambios"}
        </button>
      </div>
    </div>
  );
}

// ─── PANEL DE GRUPOS ──────────────────────────────────────────────────────────
function GruposPanel({ jugador }) {
  const [grupos, setGrupos]       = React.useState([]);
  const [directorio, setDir]      = React.useState([]);
  const [loading, setLoading]     = React.useState(true);
  const [vista, setVista]         = React.useState("lista"); // "lista" | "crear" | "detalle"
  const [grupoActivo, setGrupoActivo] = React.useState(null);

  React.useEffect(() => {
    // Cargar grupos donde el jugador es miembro o creador
    get(clubRef("grupos")).then(snap => {
      if (!snap.exists()) { setLoading(false); return; }
      const todos = Object.entries(snap.val()).map(([k,v]) => ({ ...v, _key:k }));
      const idNum = parseInt(String(jugador.id).replace(/\D/g,""), 10);
      const esMiembro = (g) => {
        if (!g.miembros) return false;
        if (g.creadorId === jugador.id) return true;
        return Object.keys(g.miembros).some(k => String(k) === String(jugador.id) || parseInt(String(k).replace(/\D/g,""),10) === idNum);
      };
      const misGrupos = todos.filter(esMiembro);
      setGrupos(misGrupos);
      setLoading(false);
    }).catch(() => setLoading(false));
    get(clubRef("directorio")).then(snap => {
      if (snap.exists()) setDir(snap.val().players || []);
    });
  }, [jugador.id]);

  const refrescarGrupos = async () => {
    const snap = await get(clubRef("grupos"));
    if (!snap.exists()) { setGrupos([]); return; }
    const idNum = parseInt(String(jugador.id).replace(/\D/g,""), 10);
    const todos = Object.entries(snap.val()).map(([k,v]) => ({ ...v, _key:k }));
    setGrupos(todos.filter(g => {
      if (!g.miembros) return false;
      if (g.creadorId === jugador.id) return true;
      return Object.keys(g.miembros).some(k => String(k) === String(jugador.id) || parseInt(String(k).replace(/\D/g,""),10) === idNum);
    }));
  };

  if (loading) return <div style={{ textAlign:"center", color:D.textSub, padding:32 }}>Cargando grupos…</div>;

  if (vista === "crear") {
    return <GrupoCrear jugador={jugador} directorio={directorio}
      onCreado={() => { refrescarGrupos(); setVista("lista"); }}
      onCancel={() => setVista("lista")} />;
  }

  if (vista === "detalle" && grupoActivo) {
    return <GrupoDetalle grupo={grupoActivo} jugador={jugador} directorio={directorio}
      onBack={() => { refrescarGrupos(); setVista("lista"); }} />;
  }

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      <button onClick={() => setVista("crear")}
        style={{ padding:"12px", border:`1px dashed ${D.gold}88`, borderRadius:12, background:`${D.gold}11`, color:D.gold, fontSize:14, fontWeight:600, cursor:"pointer", textAlign:"center" }}>
        ➕ Crear nuevo grupo
      </button>
      {grupos.length === 0 ? (
        <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>No perteneces a ningún grupo aún.</div>
      ) : grupos.map(g => {
        const numMiembros = g.miembros ? Object.keys(g.miembros).length : 0;
        const esMio = g.creadorId === jugador.id;
        return (
          <div key={g._key} onClick={() => { setGrupoActivo(g); setVista("detalle"); }}
            style={{ background:D.surface, border:`1px solid ${esMio ? D.gold+"55" : D.border}`, borderRadius:12, padding:"14px 16px", cursor:"pointer", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <div>
              <div style={{ fontSize:15, fontWeight:700, color:esMio?D.gold:D.text }}>{g.nombre}</div>
              <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>{numMiembros} miembro{numMiembros!==1?"s":""} · {esMio?"Tú lo creaste":"Miembro"}</div>
            </div>
            <div style={{ fontSize:18, color:D.textSub }}>›</div>
          </div>
        );
      })}
    </div>
  );
}

function GrupoCrear({ jugador, directorio, onCreado, onCancel }) {
  const [nombre, setNombre] = React.useState("");
  const [selIds, setSelIds] = React.useState(new Set());
  const [saving, setSaving] = React.useState(false);
  const [error, setError]   = React.useState("");

  const otros = directorio.filter(p => String(p.id) !== String(jugador.id) && p.nipHash);

  const toggleSel = (id) => {
    setSelIds(prev => {
      const s = new Set(prev);
      s.has(id) ? s.delete(id) : s.add(id);
      return s;
    });
  };

  const handleCrear = async () => {
    if (!nombre.trim()) { setError("El grupo necesita un nombre."); return; }
    if (selIds.size === 0) { setError("Selecciona al menos un jugador para invitar."); return; }
    setSaving(true);
    try {
      const grupoId = `g_${Date.now()}_${jugador.id}`;
      const miembros = {};
      miembros[String(jugador.id)] = { nombre: jugador.name, estado: "activo", joinedAt: Date.now() };

      // Crear el grupo
      await set(clubRef(`grupos/${grupoId}`), {
        nombre: nombre.trim(),
        creadorId: jugador.id,
        creadorNombre: jugador.name,
        creadoAt: Date.now(),
        miembros
      });

      // Enviar invitaciones a los seleccionados
      for (const id of selIds) {
        const p = otros.find(x => String(x.id) === String(id));
        if (!p) continue;
        const notifId = `n_${Date.now()}_${id}`;
        await set(clubRef(`notificaciones/${id}/${notifId}`), {
          tipo: "invitacion_grupo",
          grupoId,
          grupoNombre: nombre.trim(),
          deId: jugador.id,
          deNombre: jugador.name,
          estado: "pendiente",
          creadaAt: Date.now()
        });
      }
      onCreado();
    } catch(e) {
      setError("Error al crear el grupo.");
    }
    setSaving(false);
  };

  const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:14, padding:"10px 12px", width:"100%", boxSizing:"border-box" };
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
      <div style={{ fontSize:15, fontWeight:700, color:D.gold }}>Nuevo grupo</div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>Nombre del grupo</div>
        <input style={inp} value={nombre} onChange={e => setNombre(e.target.value)} placeholder="Ej: Los Chacales del Jueves" />
      </div>
      <div>
        <div style={{ fontSize:12, color:D.textSub, marginBottom:8 }}>Invitar jugadores (deben aceptar)</div>
        {otros.length === 0 ? (
          <div style={{ color:D.textSub, fontSize:13 }}>No hay más jugadores registrados.</div>
        ) : otros.map(p => (
          <div key={p.id} onClick={() => toggleSel(String(p.id))}
            style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", marginBottom:6, background:selIds.has(String(p.id))?`${D.gold}22`:D.surface, border:`1px solid ${selIds.has(String(p.id))?D.gold:D.border}`, borderRadius:10, cursor:"pointer" }}>
            <Avatar name={p.name} id={p.id} size={32} />
            <div style={{ flex:1 }}>
              <div style={{ fontSize:14, fontWeight:600 }}>{p.name}</div>
              <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc} · {fmtPlayerId(p.id)}</div>
            </div>
            <div style={{ fontSize:18 }}>{selIds.has(String(p.id)) ? "✅" : "⬜"}</div>
          </div>
        ))}
      </div>
      {error && <div style={{ color:"#e74c3c", fontSize:12 }}>{error}</div>}
      <div style={{ display:"flex", gap:10 }}>
        <button onClick={onCancel} style={{ flex:1, padding:"11px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:14, cursor:"pointer" }}>Cancelar</button>
        <button onClick={handleCrear} disabled={saving} style={{ flex:2, padding:"11px", border:"none", borderRadius:10, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:14, fontWeight:700, cursor:"pointer" }}>
          {saving ? "Creando…" : "🤝 Crear grupo"}
        </button>
      </div>
    </div>
  );
}

function GrupoDetalle({ grupo, jugador, directorio, onBack }) {
  const [saving, setSaving]     = React.useState(false);
  const [invitando, setInvitando] = React.useState(false);
  const [selIds, setSelIds]     = React.useState(new Set());
  const [msg, setMsg]           = React.useState("");

  const esDueno = grupo.creadorId === jugador.id || jugador.id === "admin";
  const miembros = grupo.miembros ? Object.entries(grupo.miembros) : [];
  const miembrosIds = new Set(miembros.map(([id]) => String(id)));
  const noMiembros = directorio.filter(p => !miembrosIds.has(String(p.id)) && p.nipHash);

  const handleEliminarGrupo = async () => {
    if (!window.confirm(`¿Eliminar el grupo "${grupo.nombre}"? Esta acción no se puede deshacer.`)) return;
    setSaving(true);
    await set(clubRef(`grupos/${grupo._key}`), null);
    onBack();
  };

  const toggleSel = (id) => {
    setSelIds(prev => { const s = new Set(prev); s.has(id)?s.delete(id):s.add(id); return s; });
  };

  const handleInvitar = async () => {
    if (selIds.size === 0) return;
    setSaving(true);
    for (const id of selIds) {
      const p = noMiembros.find(x => String(x.id) === String(id));
      if (!p) continue;
      const notifId = `n_${Date.now()}_${id}`;
      await set(clubRef(`notificaciones/${id}/${notifId}`), {
        tipo: "invitacion_grupo",
        grupoId: grupo._key,
        grupoNombre: grupo.nombre,
        deId: jugador.id,
        deNombre: jugador.name,
        estado: "pendiente",
        creadaAt: Date.now()
      });
    }
    setMsg(`✅ Invitación enviada a ${selIds.size} jugador(es).`);
    setSelIds(new Set());
    setInvitando(false);
    setSaving(false);
  };

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
      <div style={{ display:"flex", alignItems:"center", gap:10 }}>
        <button onClick={onBack} style={{ border:"none", background:"transparent", color:D.gold, fontSize:18, cursor:"pointer" }}>‹</button>
        <div style={{ fontSize:16, fontWeight:800, color:D.gold }}>{grupo.nombre}</div>
      </div>
      <div style={{ fontSize:12, color:D.textSub }}>
        Creado por {grupo.creadorNombre} · {new Date(grupo.creadoAt||0).toLocaleDateString("es-MX")}
      </div>
      <div style={{ fontSize:13, fontWeight:700, color:D.text, marginBottom:4 }}>Miembros ({miembros.length})</div>
      {miembros.map(([id, m]) => (
        <div key={id} style={{ display:"flex", alignItems:"center", gap:10, background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px" }}>
          <Avatar name={m.nombre||id} id={id} size={32} />
          <div style={{ flex:1 }}>
            <div style={{ fontSize:14 }}>{m.nombre||id}</div>
            <div style={{ fontSize:11, color:D.textSub }}>#{id} · {m.estado==="activo"?"Activo":"Pendiente"}</div>
          </div>
          {String(grupo.creadorId)===String(id) && <div style={{ fontSize:11, color:D.gold }}>👑 Creador</div>}
        </div>
      ))}
      {msg && <div style={{ color:"#2ecc71", fontSize:13 }}>{msg}</div>}
      {esDueno && !invitando && noMiembros.length > 0 && (
        <button onClick={() => setInvitando(true)}
          style={{ padding:"11px", border:`1px dashed ${D.gold}88`, borderRadius:10, background:`${D.gold}11`, color:D.gold, fontSize:13, fontWeight:600, cursor:"pointer" }}>
          ➕ Invitar más jugadores
        </button>
      )}
      {invitando && (
        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          <div style={{ fontSize:12, color:D.textSub }}>Selecciona jugadores a invitar:</div>
          {noMiembros.map(p => (
            <div key={p.id} onClick={() => toggleSel(String(p.id))}
              style={{ display:"flex", alignItems:"center", gap:10, padding:"9px 12px", background:selIds.has(String(p.id))?`${D.gold}22`:D.surface, border:`1px solid ${selIds.has(String(p.id))?D.gold:D.border}`, borderRadius:10, cursor:"pointer" }}>
              <Avatar name={p.name} id={p.id} size={28} />
              <div style={{ flex:1, fontSize:13 }}>{p.name}</div>
              <div>{selIds.has(String(p.id))?"✅":"⬜"}</div>
            </div>
          ))}
          <div style={{ display:"flex", gap:8 }}>
            <button onClick={() => { setInvitando(false); setSelIds(new Set()); }} style={{ flex:1, padding:"10px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>Cancelar</button>
            <button onClick={handleInvitar} disabled={saving||selIds.size===0} style={{ flex:2, padding:"10px", border:"none", borderRadius:10, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:13, fontWeight:700, cursor:"pointer" }}>
              {saving?"Enviando…":"Enviar invitaciones"}
            </button>
          </div>
        </div>
      )}
      {esDueno && (
        <button onClick={handleEliminarGrupo} disabled={saving}
          style={{ padding:"11px", border:`1px solid #c0392b44`, borderRadius:10, background:"#c0392b11", color:"#e74c3c", fontSize:13, cursor:"pointer", marginTop:8 }}>
          🗑️ Eliminar grupo
        </button>
      )}
    </div>
  );
}

// ─── NOTIFICACIONES ───────────────────────────────────────────────────────────
// ─── ADMIN ANUNCIOS PANEL ─────────────────────────────────────────────────────
function AdminAnunciosPanel({ appStyle, onExit }) {
  const [directorio, setDirectorio] = React.useState([]);
  const [loading, setLoading]       = React.useState(true);
  const [titulo, setTitulo]         = React.useState("");
  const [mensaje, setMensaje]       = React.useState("");
  const [categoria, setCategoria]   = React.useState("general");
  const [saving, setSaving]         = React.useState(false);
  const [msg, setMsg]               = React.useState(null);
  const [historial, setHistorial]   = React.useState([]);

  React.useEffect(() => {
    Promise.all([
      get(clubRef("directorio")),
      get(clubRef("anuncios")),
    ]).then(([d, a]) => {
      const val = d.exists() ? d.val() : {};
      const players = val.players ? (Array.isArray(val.players) ? val.players : Object.values(val.players)) : [];
      setDirectorio(players);
      if (a.exists()) {
        const arr = Object.entries(a.val())
          .map(([k,v]) => ({ ...v, _key:k }))
          .sort((a,b) => (b.creadoAt||0)-(a.creadoAt||0))
          .slice(0, 20);
        setHistorial(arr);
      }
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const CATEGORIAS = [
    { key:"general",  label:"📢 General",        color:"#FF9800" },
    { key:"torneo",   label:"🏆 Torneo",          color:D.gold   },
    { key:"fecha",    label:"📅 Próxima fecha",   color:"#4CAF50"},
    { key:"aviso",    label:"⚠️ Aviso",           color:D.danger },
  ];

  const catInfo = CATEGORIAS.find(c => c.key === categoria) || CATEGORIAS[0];

  const enviar = async () => {
    if (!titulo.trim() || !mensaje.trim()) {
      setMsg({ ok:false, text:"Escribe título y mensaje" }); return;
    }
    if (directorio.length === 0) {
      setMsg({ ok:false, text:"No hay jugadores en el directorio" }); return;
    }
    setSaving(true);
    const anuncioId = `anuncio_${Date.now()}`;
    const anuncio = {
      tipo: "anuncio",
      categoria,
      titulo: titulo.trim(),
      mensaje: mensaje.trim(),
      creadoAt: Date.now(),
      estado: "pendiente",
      deNombre: "Administrador",
    };
    try {
      // Guardar en historial de anuncios del club
      await set(clubRef(`anuncios/${anuncioId}`), anuncio);
      await set(ref(db, `clubes/club_h19/anuncios/${anuncioId}`), anuncio);
      // Enviar a cada jugador del directorio
      const writes = directorio.map(p =>
        set(clubRef(`notificaciones/${p.id}/${anuncioId}`), anuncio)
      );
      await Promise.all(writes);
      setHistorial(prev => [{ ...anuncio, _key:anuncioId }, ...prev].slice(0,20));
      setTitulo(""); setMensaje(""); setCategoria("general");
      setMsg({ ok:true, text:`✓ Anuncio enviado a ${directorio.length} jugadores` });
      setTimeout(() => setMsg(null), 3500);
    } catch(e) {
      setMsg({ ok:false, text:"Error al enviar. Intenta de nuevo." });
    }
    setSaving(false);
  };

  return (
    <div style={{ ...appStyle, overflowY:"auto" }}>
      {/* Header */}
      <div style={{ background:`linear-gradient(135deg,#2C1A00,#4A3000)`, padding:"14px 16px", display:"flex", alignItems:"center", gap:10 }}>
        <button onClick={onExit} style={{ background:"none", border:"none", color:D.gold, fontSize:22, cursor:"pointer" }}>{"<"}</button>
        <div style={{ flex:1 }}>
          <div style={{ fontSize:16, fontWeight:900, color:"#FF9800" }}>📢 Enviar Anuncio</div>
          <div style={{ fontSize:11, color:D.textSub }}>{loading ? "Cargando..." : `${directorio.length} jugadores en el directorio`}</div>
        </div>
      </div>

      <div style={{ padding:"12px 12px 80px", display:"flex", flexDirection:"column", gap:12 }}>
        {/* Redactar */}
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:14, padding:"16px" }}>
          <div style={{ fontSize:12, fontWeight:700, color:"#FF9800", marginBottom:12 }}>Nuevo anuncio</div>

          {/* Categoría */}
          <div style={{ fontSize:10, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Categoría</div>
          <div style={{ display:"flex", gap:6, flexWrap:"wrap", marginBottom:14 }}>
            {CATEGORIAS.map(c => (
              <button key={c.key} onClick={() => setCategoria(c.key)}
                style={{ padding:"6px 12px", border:`1px solid ${categoria===c.key?c.color:D.border}`, borderRadius:20, background:categoria===c.key?c.color+"22":"transparent", color:categoria===c.key?c.color:D.textSub, fontSize:12, fontWeight:categoria===c.key?700:400, cursor:"pointer" }}>
                {c.label}
              </button>
            ))}
          </div>

          {/* Título */}
          <div style={{ fontSize:10, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Título</div>
          <input value={titulo} onChange={e => setTitulo(e.target.value)} placeholder="Ej: Próximo torneo — Sábado 15 Nov"
            style={{ width:"100%", padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.bg, color:D.text, fontSize:14, fontWeight:600, marginBottom:12, boxSizing:"border-box" }} />

          {/* Mensaje */}
          <div style={{ fontSize:10, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:6 }}>Mensaje</div>
          <textarea value={mensaje} onChange={e => setMensaje(e.target.value)} placeholder="Escribe aquí el detalle del anuncio…" rows={4}
            style={{ width:"100%", padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.bg, color:D.text, fontSize:13, resize:"vertical", marginBottom:14, boxSizing:"border-box", fontFamily:"inherit" }} />

          {/* Preview */}
          {(titulo || mensaje) && (
            <div style={{ background:D.bg, border:`1px solid ${catInfo.color}44`, borderRadius:10, padding:"10px 12px", marginBottom:14 }}>
              <div style={{ fontSize:10, color:D.textSub, marginBottom:6 }}>Vista previa</div>
              <div style={{ fontSize:11, fontWeight:700, color:catInfo.color, marginBottom:4 }}>{catInfo.label}</div>
              <div style={{ fontSize:14, fontWeight:700, color:D.text, marginBottom:4 }}>{titulo||"Sin título"}</div>
              <div style={{ fontSize:12, color:D.textSub, whiteSpace:"pre-wrap" }}>{mensaje||"Sin mensaje"}</div>
            </div>
          )}

          {msg && (
            <div style={{ padding:"10px 12px", borderRadius:10, background:msg.ok?"#4CAF5022":"#f4433622", border:`1px solid ${msg.ok?"#4CAF50":"#f44336"}44`, color:msg.ok?"#4CAF50":D.danger, fontSize:13, fontWeight:600, marginBottom:12 }}>
              {msg.text}
            </div>
          )}

          <button onClick={enviar} disabled={saving || loading}
            style={{ width:"100%", padding:"13px", border:"none", borderRadius:12, background:saving?"#555":`linear-gradient(135deg,#E65100,#FF9800)`, color:"#fff", fontSize:15, fontWeight:800, cursor:saving?"not-allowed":"pointer", letterSpacing:0.5 }}>
            {saving ? "Enviando…" : `📢 Enviar a ${directorio.length} jugadores`}
          </button>
        </div>

        {/* Historial de anuncios enviados */}
        {historial.length > 0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:14, padding:"14px 16px" }}>
            <div style={{ fontSize:12, fontWeight:700, color:D.textSub, marginBottom:12 }}>Anuncios anteriores</div>
            {historial.map(a => {
              const cat = CATEGORIAS.find(c => c.key === a.categoria) || CATEGORIAS[0];
              const fecha = a.creadoAt ? new Date(a.creadoAt).toLocaleString("es-MX",{dateStyle:"short",timeStyle:"short"}) : "";
              return (
                <div key={a._key} style={{ paddingBottom:12, marginBottom:12, borderBottom:`1px solid ${D.border}44` }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:8 }}>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:10, color:cat.color, fontWeight:700, marginBottom:3 }}>{cat.label} · {fecha}</div>
                      <div style={{ fontSize:13, fontWeight:700, color:D.text }}>{a.titulo}</div>
                      <div style={{ fontSize:11, color:D.textSub, marginTop:3, whiteSpace:"pre-wrap" }}>{a.mensaje}</div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

function NotificacionesPanel({ jugador, onBadgeChange }) {
  const [notifs, setNotifs]   = React.useState([]);
  const [loading, setLoading] = React.useState(true);
  const [saving, setSaving]   = React.useState(null);

  const cargar = React.useCallback(async () => {
    const snap = await get(clubRef(`notificaciones/${jugador.id}`));
    if (!snap.exists()) { setNotifs([]); setLoading(false); return; }
    const lista = Object.entries(snap.val())
      .map(([k,v]) => ({ ...v, _key:k }))
      .filter(n => n.estado === "pendiente")
      .sort((a,b) => (b.creadaAt||0)-(a.creadaAt||0));
    setNotifs(lista);
    if (onBadgeChange) onBadgeChange(lista.length);
    setLoading(false);
  }, [jugador.id]);

  React.useEffect(() => { cargar(); }, [cargar]);

  const responder = async (notif, respuesta) => {
    setSaving(notif._key);
    try {
      // Actualizar estado de la notificación
      await set(clubRef(`notificaciones/${jugador.id}/${notif._key}/estado`), respuesta);

      if (respuesta === "aceptada") {
        // Agregar al jugador como miembro del grupo
        await set(clubRef(`grupos/${notif.grupoId}/miembros/${jugador.id}`), {
          nombre: jugador.name,
          estado: "activo",
          joinedAt: Date.now()
        });
      }
      await cargar();
    } catch(e) {}
    setSaving(null);
  };

  const marcarLeido = async (notif) => {
    await set(clubRef(`notificaciones/${jugador.id}/${notif._key}/estado`), "leido").catch(()=>{});
    await cargar();
  };

  const CAT_COLORS = { torneo: D.gold, fecha:"#4CAF50", aviso:D.danger, general:"#FF9800" };
  const CAT_LABELS = { torneo:"🏆 Torneo", fecha:"📅 Próxima fecha", aviso:"⚠️ Aviso", general:"📢 General" };

  if (loading) return <div style={{ textAlign:"center", color:D.textSub, padding:32 }}>Cargando notificaciones…</div>;

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      {notifs.length === 0 ? (
        <div style={{ textAlign:"center", color:D.textSub, padding:32, fontSize:13 }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🔔</div>
          Sin notificaciones pendientes.
        </div>
      ) : notifs.map(n => {
        // Anuncio del admin
        if (n.tipo === "anuncio") {
          const color = CAT_COLORS[n.categoria] || "#FF9800";
          const catLabel = CAT_LABELS[n.categoria] || "📢 General";
          const fecha = n.creadoAt ? new Date(n.creadoAt).toLocaleString("es-MX",{dateStyle:"short",timeStyle:"short"}) : "";
          return (
            <div key={n._key} style={{ background:D.surface, border:`1px solid ${color}44`, borderRadius:12, padding:"14px 16px" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:8 }}>
                <div style={{ fontSize:11, fontWeight:700, color, background:color+"18", padding:"3px 10px", borderRadius:20 }}>{catLabel}</div>
                <div style={{ fontSize:10, color:D.textSub }}>{fecha}</div>
              </div>
              <div style={{ fontSize:15, fontWeight:800, color:D.text, marginBottom:6 }}>{n.titulo}</div>
              <div style={{ fontSize:13, color:D.textSub, whiteSpace:"pre-wrap", marginBottom:12 }}>{n.mensaje}</div>
              <button onClick={() => marcarLeido(n)} disabled={saving===n._key}
                style={{ width:"100%", padding:"9px", border:`1px solid ${color}44`, borderRadius:8, background:color+"18", color, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                {saving===n._key ? "…" : "✓ Entendido"}
              </button>
            </div>
          );
        }
        // Invitación a grupo (original)
        return (
          <div key={n._key} style={{ background:D.surface, border:`1px solid ${D.gold}44`, borderRadius:12, padding:"14px 16px" }}>
            <div style={{ fontSize:14, fontWeight:700, color:D.text, marginBottom:4 }}>
              📩 Invitación a grupo
            </div>
            <div style={{ fontSize:13, color:D.textSub, marginBottom:10 }}>
              <b style={{ color:D.text }}>{n.deNombre}</b> te invita al grupo <b style={{ color:D.gold }}>{n.grupoNombre}</b>
            </div>
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={() => responder(n, "rechazada")} disabled={saving===n._key}
                style={{ flex:1, padding:"9px", border:`1px solid #c0392b44`, borderRadius:8, background:"#c0392b11", color:"#e74c3c", fontSize:13, cursor:"pointer" }}>
                ✕ Rechazar
              </button>
              <button onClick={() => responder(n, "aceptada")} disabled={saving===n._key}
                style={{ flex:2, padding:"9px", border:"none", borderRadius:8, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:13, fontWeight:700, cursor:"pointer" }}>
                {saving===n._key ? "…" : "✓ Aceptar invitación"}
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── ADMIN GRUPOS PANEL ───────────────────────────────────────────────────────
// El administrador tiene control total: crear, renombrar, agregar/quitar
// miembros y eliminar grupos — sin flujo de invitaciones.
function AdminGruposPanel({ directorio }) {
  const [grupos, setGrupos]           = React.useState([]);
  const [loading, setLoading]         = React.useState(true);
  const [vista, setVista]             = React.useState("lista"); // "lista" | "crear" | "detalle"
  const [grupoActivo, setGrupoActivo] = React.useState(null);
  const [saving, setSaving]           = React.useState(false);
  const [msg, setMsg]                 = React.useState("");

  // ── Crear ──
  const [nuevoNombre, setNuevoNombre] = React.useState("");
  const [nuevoSel, setNuevoSel]       = React.useState(new Set());

  // ── Detalle edición ──
  const [editNombre, setEditNombre]   = React.useState("");
  const [editando, setEditando]       = React.useState(false);

  const cargar = React.useCallback(async () => {
    setLoading(true);
    const snap = await get(clubRef("grupos")).catch(() => null);
    if (!snap || !snap.exists()) { setGrupos([]); setLoading(false); return; }
    setGrupos(Object.entries(snap.val()).map(([k,v]) => ({ ...v, _key:k })));
    setLoading(false);
  }, []);

  React.useEffect(() => { cargar(); }, [cargar]);

  const flashMsg = (txt) => { setMsg(txt); setTimeout(() => setMsg(""), 2500); };

  // ── Crear grupo directamente (sin invitaciones) ──
  const handleCrear = async () => {
    if (!nuevoNombre.trim()) return;
    setSaving(true);
    const grupoId = `g_${Date.now()}_admin`;
    const miembros = {};
    for (const id of nuevoSel) {
      const p = directorio.find(x => String(x.id) === String(id));
      if (p) miembros[String(id)] = { nombre: p.name, estado: "activo", joinedAt: Date.now() };
    }
    await set(clubRef(`grupos/${grupoId}`), {
      nombre: nuevoNombre.trim(),
      creadorId: "admin",
      creadorNombre: "Administrador",
      creadoAt: Date.now(),
      miembros,
    });
    setNuevoNombre(""); setNuevoSel(new Set());
    await cargar();
    setSaving(false);
    setVista("lista");
    flashMsg("✅ Grupo creado.");
  };

  // ── Renombrar grupo ──
  const handleRenombrar = async () => {
    if (!editNombre.trim() || !grupoActivo) return;
    setSaving(true);
    const g = { ...grupoActivo, nombre: editNombre.trim() };
    await set(clubRef(`grupos/${grupoActivo._key}/nombre`), editNombre.trim());
    setGrupoActivo(g);
    setEditando(false);
    setSaving(false);
    flashMsg("✅ Nombre actualizado.");
  };

  // ── Agregar miembro directo ──
  const handleAgregarMiembro = async (p) => {
    if (!grupoActivo) return;
    setSaving(true);
    await set(clubRef(`grupos/${grupoActivo._key}/miembros/${p.id}`), {
      nombre: p.name, estado: "activo", joinedAt: Date.now()
    });
    const snap = await get(clubRef(`grupos/${grupoActivo._key}`));
    if (snap.exists()) setGrupoActivo({ ...snap.val(), _key: grupoActivo._key });
    setSaving(false);
    flashMsg(`✅ ${p.name} agregado al grupo.`);
  };

  // ── Quitar miembro ──
  const handleQuitarMiembro = async (id, nombre) => {
    if (!grupoActivo) return;
    setSaving(true);
    await set(clubRef(`grupos/${grupoActivo._key}/miembros/${id}`), null);
    const snap = await get(clubRef(`grupos/${grupoActivo._key}`));
    if (snap.exists()) setGrupoActivo({ ...snap.val(), _key: grupoActivo._key });
    setSaving(false);
    flashMsg(`${nombre} removido del grupo.`);
  };

  // ── Eliminar grupo ──
  const handleEliminar = async (g) => {
    if (!window.confirm(`¿Eliminar el grupo "${g.nombre}"? Esta acción no se puede deshacer.`)) return;
    await set(clubRef(`grupos/${g._key}`), null);
    if (vista === "detalle") setVista("lista");
    cargar();
  };

  if (loading) return <div style={{ textAlign:"center", color:D.textSub, padding:32 }}>Cargando grupos…</div>;

  // ── VISTA: CREAR ──
  if (vista === "crear") {
    const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:14, padding:"10px 12px", width:"100%", boxSizing:"border-box" };
    return (
      <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <button onClick={() => setVista("lista")} style={{ border:"none", background:"transparent", color:D.gold, fontSize:18, cursor:"pointer" }}>‹</button>
          <div style={{ fontSize:16, fontWeight:800, color:D.gold }}>Nuevo grupo</div>
        </div>
        <div>
          <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>Nombre del grupo</div>
          <input style={inp} value={nuevoNombre} onChange={e => setNuevoNombre(e.target.value)} placeholder="Ej: Los Chacales del Jueves" />
        </div>
        <div>
          <div style={{ fontSize:12, color:D.textSub, marginBottom:8 }}>Seleccionar miembros (ingreso inmediato, sin invitación)</div>
          {directorio.length === 0
            ? <div style={{ color:D.textSub, fontSize:13 }}>No hay jugadores en el directorio.</div>
            : directorio.map(p => (
              <div key={p.id} onClick={() => setNuevoSel(prev => { const s=new Set(prev); s.has(String(p.id))?s.delete(String(p.id)):s.add(String(p.id)); return s; })}
                style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", marginBottom:6, background:nuevoSel.has(String(p.id))?`${D.gold}22`:D.surface, border:`1px solid ${nuevoSel.has(String(p.id))?D.gold:D.border}`, borderRadius:10, cursor:"pointer" }}>
                <Avatar name={p.name} id={p.id} size={32} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:14, fontWeight:600 }}>{p.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc} · {fmtPlayerId(p.id)}</div>
                </div>
                <div style={{ fontSize:18 }}>{nuevoSel.has(String(p.id)) ? "✅" : "⬜"}</div>
              </div>
            ))
          }
        </div>
        {msg && <div style={{ color:"#2ecc71", fontSize:13 }}>{msg}</div>}
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={() => setVista("lista")} style={{ flex:1, padding:"11px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:14, cursor:"pointer" }}>Cancelar</button>
          <button onClick={handleCrear} disabled={saving || !nuevoNombre.trim()}
            style={{ flex:2, padding:"11px", border:"none", borderRadius:10, background:nuevoNombre.trim()?`linear-gradient(135deg,${D.gold},#B8860B)`:"#555", color:"#000", fontSize:14, fontWeight:700, cursor:"pointer" }}>
            {saving ? "Creando…" : `🤝 Crear grupo (${nuevoSel.size} miembros)`}
          </button>
        </div>
      </div>
    );
  }

  // ── VISTA: DETALLE ──
  if (vista === "detalle" && grupoActivo) {
    const miembros = grupoActivo.miembros ? Object.entries(grupoActivo.miembros) : [];
    const miembrosIds = new Set(miembros.map(([id]) => String(id)));
    const noMiembros = directorio.filter(p => !miembrosIds.has(String(p.id)));
    const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:14, padding:"9px 12px", flex:1, boxSizing:"border-box" };

    return (
      <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
        {/* Header detalle */}
        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
          <button onClick={() => { setVista("lista"); setEditando(false); cargar(); }} style={{ border:"none", background:"transparent", color:D.gold, fontSize:18, cursor:"pointer" }}>‹</button>
          {editando ? (
            <div style={{ display:"flex", gap:8, flex:1 }}>
              <input style={{ ...inp, flex:1 }} value={editNombre} onChange={e => setEditNombre(e.target.value)} autoFocus />
              <button onClick={handleRenombrar} disabled={saving} style={{ padding:"8px 14px", border:"none", borderRadius:10, background:D.gold, color:"#000", fontSize:13, fontWeight:700, cursor:"pointer" }}>{saving?"…":"✓"}</button>
              <button onClick={() => setEditando(false)} style={{ padding:"8px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>✕</button>
            </div>
          ) : (
            <div style={{ flex:1, display:"flex", alignItems:"center", gap:8 }}>
              <div style={{ fontSize:16, fontWeight:800, color:D.gold }}>{grupoActivo.nombre}</div>
              <button onClick={() => { setEditNombre(grupoActivo.nombre); setEditando(true); }}
                style={{ padding:"4px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>✏️ Renombrar</button>
            </div>
          )}
        </div>
        <div style={{ fontSize:12, color:D.textSub }}>
          Creado: {new Date(grupoActivo.creadoAt||0).toLocaleDateString("es-MX")} · {grupoActivo.creadorNombre||"Admin"}
        </div>
        {msg && <div style={{ color:"#2ecc71", fontSize:13, fontWeight:600 }}>{msg}</div>}

        {/* Miembros actuales */}
        <div style={{ fontSize:13, fontWeight:700, color:D.text }}>Miembros ({miembros.length})</div>
        {miembros.length === 0
          ? <div style={{ color:D.textSub, fontSize:13 }}>Sin miembros aún.</div>
          : miembros.map(([id, m]) => (
            <div key={id} style={{ display:"flex", alignItems:"center", gap:10, background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px" }}>
              <Avatar name={m.nombre||id} id={id} size={32} />
              <div style={{ flex:1 }}>
                <div style={{ fontSize:14, fontWeight:600 }}>{m.nombre||id}</div>
                <div style={{ fontSize:11, color:D.textSub }}>{fmtPlayerId(id)}</div>
              </div>
              <button onClick={() => handleQuitarMiembro(id, m.nombre||id)} disabled={saving}
                style={{ padding:"5px 10px", border:`1px solid #c0392b44`, borderRadius:8, background:"#c0392b11", color:"#e74c3c", fontSize:12, cursor:"pointer" }}>
                ✕ Quitar
              </button>
            </div>
          ))
        }

        {/* Agregar miembros del directorio */}
        {noMiembros.length > 0 && (
          <>
            <div style={{ fontSize:13, fontWeight:700, color:D.text, marginTop:4 }}>Agregar del directorio</div>
            {noMiembros.map(p => (
              <div key={p.id} style={{ display:"flex", alignItems:"center", gap:10, background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, padding:"10px 12px" }}>
                <Avatar name={p.name} id={p.id} size={32} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:14 }}>{p.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>HC {p.hc} · {fmtPlayerId(p.id)}</div>
                </div>
                <button onClick={() => handleAgregarMiembro(p)} disabled={saving}
                  style={{ padding:"5px 12px", border:`1px solid ${D.gold}55`, borderRadius:8, background:`${D.gold}11`, color:D.gold, fontSize:12, fontWeight:600, cursor:"pointer" }}>
                  + Agregar
                </button>
              </div>
            ))}
          </>
        )}

        {/* Eliminar grupo */}
        <button onClick={() => handleEliminar(grupoActivo)} disabled={saving}
          style={{ marginTop:8, padding:"11px", border:`1px solid #c0392b44`, borderRadius:10, background:"#c0392b11", color:"#e74c3c", fontSize:13, cursor:"pointer" }}>
          🗑️ Eliminar este grupo
        </button>
      </div>
    );
  }

  // ── VISTA: LISTA ──
  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      {msg && <div style={{ color:"#2ecc71", fontSize:13, fontWeight:600, padding:"8px 12px", background:"#0D1F0D", border:"1px solid #4CAF5044", borderRadius:10 }}>{msg}</div>}
      <button onClick={() => { setNuevoNombre(""); setNuevoSel(new Set()); setVista("crear"); }}
        style={{ padding:"12px", border:`1px dashed ${D.gold}88`, borderRadius:12, background:`${D.gold}11`, color:D.gold, fontSize:14, fontWeight:600, cursor:"pointer", textAlign:"center" }}>
        ➕ Crear nuevo grupo
      </button>
      {grupos.length === 0 ? (
        <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>No hay grupos creados aún.</div>
      ) : grupos.map(g => {
        const numMiembros = g.miembros ? Object.keys(g.miembros).length : 0;
        const fechaStr = new Date(g.creadoAt||0).toLocaleDateString("es-MX");
        return (
          <div key={g._key} style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px", display:"flex", justifyContent:"space-between", alignItems:"flex-start", gap:10 }}>
            <div onClick={() => { setGrupoActivo(g); setEditando(false); setVista("detalle"); }} style={{ flex:1, cursor:"pointer" }}>
              <div style={{ fontSize:15, fontWeight:700, color:D.gold }}>{g.nombre}</div>
              <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
                {numMiembros} miembro{numMiembros!==1?"s":""} · {g.creadorNombre||"Admin"} · {fechaStr}
              </div>
            </div>
            <div style={{ display:"flex", gap:6 }}>
              <button onClick={() => { setGrupoActivo(g); setEditando(false); setVista("detalle"); }}
                style={{ padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>
                Editar
              </button>
              <button onClick={() => handleEliminar(g)}
                style={{ padding:"5px 10px", border:`1px solid #c0392b44`, borderRadius:8, background:"#c0392b11", color:"#e74c3c", fontSize:11, cursor:"pointer" }}>
                🗑️
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── JUGADOR RONDA SCREEN ─────────────────────────────────────────────────────
// Pantalla de ronda individual: el jugador registra sus golpes hoyo por hoyo.
// Solo guarda en historial y actualiza WHS — sin apuestas.
function JugadorRondaScreen({ jugador, appStyle, onTerminada, onCancelar }) {
  const FASE = { CONFIG:"config", JUGANDO:"jugando", RESUMEN:"resumen" };
  const [fase, setFase]         = React.useState(FASE.CONFIG);
  const [campo, setCampo]       = React.useState("huerta");
  const [nHoles, setNHoles]     = React.useState(9);
  const [saleHoyo, setSaleHoyo] = React.useState(1);
  const [guardando, setGuardando] = React.useState(false);
  const [guardado, setGuardado]   = React.useState(false);

  // Modo: "individual" | "grupo"
  const [modoRonda, setModoRonda] = React.useState("individual");
  const [grupos, setGrupos]       = React.useState([]);
  const [loadingGrupos, setLoadingGrupos] = React.useState(false);
  const [grupoSel, setGrupoSel]   = React.useState(null); // grupo seleccionado
  // jugadoresRonda: array de { id, name, hc } — jugador propio + miembros del grupo
  const [jugadoresRonda, setJugadoresRonda] = React.useState([{ id: jugador.id, name: jugador.name, hc: jugador.hc }]);
  // jugActivo: en modo grupo, qué fila (jugador) tiene foco para +/- con botones grandes
  const [jugActivo, setJugActivo] = React.useState(0);

  // scores[jugadorIdx][hoyoIdx]
  const [scores, setScores] = React.useState(() => [[...Array(9).fill(null)]]);
  const [hoyoActual, setHoyoActual] = React.useState(0);

  // Cargar grupos del jugador
  React.useEffect(() => {
    if (modoRonda !== "grupo") return;
    setLoadingGrupos(true);
    get(clubRef("grupos")).then(snap => {
      if (!snap.exists()) { setGrupos([]); setLoadingGrupos(false); return; }
      const todos = Object.entries(snap.val()).map(([k,v]) => ({ ...v, _key:k }));
      // Solo grupos donde el jugador es miembro activo
      const miGrupos = todos.filter(g =>
        g.miembros && Object.entries(g.miembros).some(([id, m]) =>
          String(id) === String(jugador.id) && m.estado === "activo"
        )
      );
      setGrupos(miGrupos);
      setLoadingGrupos(false);
    }).catch(() => setLoadingGrupos(false));
  }, [modoRonda, jugador.id]);

  // Cuando se selecciona un grupo (modo grupo), armar la lista de jugadores
  React.useEffect(() => {
    if (modoRonda === "grupo" && grupoSel) {
      const miembros = Object.entries(grupoSel.miembros || {})
        .filter(([, m]) => m.estado === "activo")
        .map(([id, m]) => ({ id, name: m.nombre || id, hc: m.hc || 0 }));
      const propio = miembros.find(m => String(m.id) === String(jugador.id));
      const resto  = miembros.filter(m => String(m.id) !== String(jugador.id));
      const orden  = propio ? [propio, ...resto] : [{ id: jugador.id, name: jugador.name, hc: jugador.hc }, ...miembros];
      setJugadoresRonda(orden);
    }
  }, [modoRonda, grupoSel, jugador]);

  const campoConfig  = CAMPOS[campo] || CAMPOS["huerta"];
  const parsCompleto = campoConfig.pares || Array(18).fill(4);

  const parsOrden = React.useMemo(() => {
    const pars9 = parsCompleto.slice(0, 9);
    const orden = [];
    for (let i = 0; i < nHoles; i++) orden.push(pars9[(saleHoyo - 1 + i) % 9]);
    return orden;
  }, [campo, nHoles, saleHoyo, parsCompleto]);

  const hoyoReal = (hoyoIdx) => ((saleHoyo - 1 + hoyoIdx) % 9) + 1;

  // Re-inicializar scores cuando cambia la configuración de campo/hoyos
  React.useEffect(() => {
    const nJ = jugadoresRonda.length || 1;
    setScores(Array.from({ length: nJ }, () => Array(nHoles).fill(null)));
    setHoyoActual(0);
    setJugActivo(0);
  }, [nHoles, campo, saleHoyo]); // eslint-disable-line react-hooks/exhaustive-deps

  // Score del jugador activo en el hoyo actual
  const scoreActual = (scores[jugActivo]?.[hoyoActual]) ?? parsOrden[hoyoActual] ?? 4;
  const setScoreActual = (val) => setScores(prev => {
    const s = prev.map(row => [...row]);
    if (!s[jugActivo]) s[jugActivo] = Array(nHoles).fill(null);
    s[jugActivo][hoyoActual] = Math.max(1, val);
    return s;
  });

  const parTotal    = parsOrden.reduce((a, b) => a + b, 0);
  // Para el jugador propio (índice 0): hoyos anotados
  const holesJugados = (scores[0] || []).filter(s => s !== null).length;
  // Total del jugador activo
  const totalActivo = (scores[jugActivo] || []).reduce((a,b) => a + (b ?? 0), 0);

  // Avanzar jugador activo dentro del mismo hoyo, luego al siguiente hoyo
  const confirmarHoyo = () => {
    // Completar con par si algún jugador no anotó
    setScores(prev => {
      const s = prev.map(row => [...row]);
      s.forEach((row, ji) => { if (row[hoyoActual] === null) row[hoyoActual] = parsOrden[hoyoActual]; });
      return s;
    });
  };

  const irAnterior = () => { if (hoyoActual > 0) { setHoyoActual(h => h-1); setJugActivo(0); } };
  const irSiguiente = () => {
    confirmarHoyo();
    if (hoyoActual < nHoles - 1) { setHoyoActual(h => h+1); setJugActivo(0); }
    else setFase(FASE.RESUMEN);
  };

  const guardarRonda = async () => {
    setGuardando(true);
    const fecha = new Date();
    const fechaStr = `${fecha.getDate().toString().padStart(2,'0')}/${(fecha.getMonth()+1).toString().padStart(2,'0')}`;
    const rondaId = `ind_${jugador.id}_${Date.now()}`;
    const modo = modoRonda === "grupo" && grupoSel ? "grupal" : "individual";
    const nombre = modo === "grupal"
      ? `Ronda ${grupoSel.nombre} · ${fechaStr}`
      : `Ronda individual · ${fechaStr}`;

    const fullScoresArr = jugadoresRonda.map((_, ji) =>
      (scores[ji] || []).map((s, hi) => s ?? parsOrden[hi])
    );
    const jugadoresDetalle = jugadoresRonda.map((jug, ji) => {
      const bruto = fullScoresArr[ji].reduce((a,b) => a+b, 0);
      const hcEfectivo = nHoles <= 9 ? Math.ceil((jug.hc||0)/2) : (jug.hc||0);
      return { nombre: jug.name, id: jug.id, hc: jug.hc||0, bruto, neto: bruto - hcEfectivo };
    });
    // Ganador: menor neto
    const ganadorIdx = jugadoresDetalle.reduce((best, j, i) => j.neto < jugadoresDetalle[best].neto ? i : best, 0);

    const histData = {
      nombre, campo, nHoles, fecha: fechaStr, fechaTs: Date.now(),
      modoIndividual: modo === "individual",
      grupoNombre: modo === "grupal" ? grupoSel.nombre : null,
      playerNames: jugadoresRonda.map(j => j.name),
      playerIds: jugadoresRonda.map(j => String(j.id)),
      playerOptsArr: jugadoresRonda.map(() => ({ score:true, marcas:false, tarjetas:false })),
      scoresPorHoyo: fullScoresArr,
      pars: parsOrden,
      jugadores: jugadoresDetalle,
      ganador: jugadoresDetalle[ganadorIdx]?.nombre || jugador.name,
    };
    try {
      await set(clubRef(`historial/${rondaId}`), histData);
      setGuardado(true);
      setTimeout(() => onTerminada(), 1500);
    } catch(e) {
      alert("Error al guardar la ronda: " + e.message);
      setGuardando(false);
    }
  };

  // Siempre forzar fondo y color para evitar pantalla en blanco
  const appSt = { minHeight:"100vh", background:D.bg, color:D.text, fontFamily:"system-ui,sans-serif", ...(appStyle||{}) };

  // ── FASE: CONFIG ──
  if (fase === FASE.CONFIG) {
    const inp = { background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, color:D.text, fontSize:14, padding:"10px 12px", width:"100%", boxSizing:"border-box" };
    return (
      <div style={appSt}>
        <div style={{ padding:"16px 16px 80px" }}>
          {/* Header */}
          <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:16 }}>
            <button onClick={onCancelar} style={{ border:"none", background:"transparent", color:D.gold, fontSize:22, cursor:"pointer", padding:0 }}>‹</button>
            <div style={{ fontSize:18, fontWeight:800, color:D.gold }}>Nueva ronda individual</div>
          </div>

          {/* Aviso: esta ronda es para historial/WHS */}
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"12px 14px", marginBottom:16 }}>
            <div style={{ fontSize:13, color:D.text, fontWeight:600, marginBottom:4 }}>📊 Ronda para historial y WHS</div>
            <div style={{ fontSize:12, color:D.textSub }}>Anota tu ronda para guardarla en tu historial y actualizar tu Handicap Index (WHS).</div>
            <div style={{ height:1, background:D.border, margin:"10px 0" }} />
            <div style={{ fontSize:12, color:D.textSub }}>¿Vas a jugar con apuestas (score, marcas, tarjetas)?</div>
            <div style={{ fontSize:12, color:D.gold, marginTop:4, fontWeight:600 }}>→ Usa "Entrar con código de grupo" desde la pantalla de inicio.</div>
          </div>

          {/* Campo */}
          <div style={{ marginBottom:16 }}>
            <div style={{ fontSize:12, color:D.textSub, marginBottom:6, fontWeight:600 }}>Campo</div>
            <select style={inp} value={campo} onChange={e => setCampo(e.target.value)}>
              {Object.entries(CAMPOS).map(([k,v]) => (
                <option key={k} value={k}>{v.nombre}</option>
              ))}
            </select>
          </div>

          {/* Número de hoyos */}
          <div style={{ marginBottom:16 }}>
            <div style={{ fontSize:12, color:D.textSub, marginBottom:6, fontWeight:600 }}>Hoyos a jugar</div>
            <div style={{ display:"flex", gap:8 }}>
              {[9, 18].map(n => (
                <button key={n} onClick={() => setNHoles(n)}
                  style={{ flex:1, padding:"11px", border:`1px solid ${nHoles===n?D.gold:D.border}`, borderRadius:10, background:nHoles===n?`${D.gold}22`:"transparent", color:nHoles===n?D.gold:D.textSub, fontSize:14, fontWeight:700, cursor:"pointer" }}>
                  {n} hoyos
                </button>
              ))}
            </div>
          </div>

          {/* Hoyo de salida */}
          <div style={{ marginBottom:24 }}>
            <div style={{ fontSize:12, color:D.textSub, marginBottom:6, fontWeight:600 }}>Hoyo de salida</div>
            <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
              {Array.from({length:9},(_,i)=>i+1).map(n => (
                <button key={n} onClick={() => setSaleHoyo(n)}
                  style={{ width:44, height:44, border:`1px solid ${saleHoyo===n?D.gold:D.border}`, borderRadius:10, background:saleHoyo===n?`${D.gold}22`:"transparent", color:saleHoyo===n?D.gold:D.textSub, fontSize:15, fontWeight:700, cursor:"pointer" }}>
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Resumen configuración */}
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px", marginBottom:20 }}>
            <div style={{ fontSize:13, color:D.textSub, marginBottom:4 }}>Resumen</div>
            <div style={{ fontSize:14, fontWeight:600 }}>{campoConfig.nombre}</div>
            <div style={{ fontSize:12, color:D.textSub, marginTop:4 }}>
              {nHoles} hoyos · Sale en hoyo {saleHoyo} · Par {parsOrden.reduce((a,b)=>a+b,0)}
            </div>
            <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
              Orden: {Array.from({length:nHoles},(_,i)=>hoyoReal(i)).join(" → ")}
            </div>
          </div>

          <button onClick={() => setFase(FASE.JUGANDO)}
            style={{ width:"100%", padding:"14px", border:"none", borderRadius:12, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:15, fontWeight:800, cursor:"pointer" }}>
            ⛳ Iniciar ronda
          </button>
        </div>
      </div>
    );
  }

  // ── FASE: JUGANDO ──
  if (fase === FASE.JUGANDO) {
    const par = parsOrden[hoyoActual];
    const sc   = scoreActual;
    const diff = sc - par;
    const diffColor = diff < 0 ? "#2ecc71" : diff === 0 ? D.textSub : D.gold;
    const diffLabel = diff === 0 ? "Par" : diff > 0 ? `+${diff}` : String(diff);

    const miniCards = Array.from({length: nHoles}, (_, i) => {
      const s = scores[0]?.[i] ?? null;
      const p = parsOrden[i];
      const activo = i === hoyoActual;
      let bg = "transparent", col = D.textSub;
      if (activo) { bg = D.gold; col = "#000"; }
      else if (s !== null) {
        const d = s - p;
        if (d <= -2) { bg="#FFD700"; col="#000"; }
        else if (d === -1) { bg="#2ecc71"; col="#fff"; }
        else if (d === 0)  { bg="#888"; col="#fff"; }
        else if (d === 1)  { bg="#e67e22"; col="#fff"; }
        else               { bg="#c0392b"; col="#fff"; }
      }
      return (
        <div key={i} onClick={() => setHoyoActual(i)}
          style={{ width:32, height:32, borderRadius:6, background:bg, border:`1px solid ${activo?D.gold:D.border}`, display:"flex", alignItems:"center", justifyContent:"center", fontSize:11, fontWeight:700, color:col, cursor:"pointer" }}>
          {hoyoReal(i)}
        </div>
      );
    });

    return (
      <div style={appSt}>
        <div style={{ padding:"14px 16px", display:"flex", flexDirection:"column", gap:14, minHeight:"100vh", boxSizing:"border-box" }}>
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center" }}>
            <button onClick={onCancelar} style={{ border:"none", background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>✕ Cancelar</button>
            <div style={{ fontSize:13, fontWeight:700, color:D.gold }}>{campoConfig.nombre} — Hoyo {hoyoReal(hoyoActual)}</div>
            <div style={{ fontSize:13, color:D.textSub }}>{holesJugados}/{nHoles}</div>
          </div>

          <div style={{ display:"flex", flexWrap:"wrap", gap:4, justifyContent:"center" }}>{miniCards}</div>

          <div style={{ background:D.surface, border:`2px solid ${D.gold}55`, borderRadius:16, padding:"20px 16px", display:"flex", flexDirection:"column", alignItems:"center", gap:8, flex:1 }}>
            <div style={{ fontSize:12, color:D.textSub, fontWeight:600, textTransform:"uppercase", letterSpacing:1 }}>Hoyo {hoyoReal(hoyoActual)} · Par {par}</div>
            <div style={{ display:"flex", alignItems:"center", gap:20, margin:"8px 0" }}>
              <button onClick={() => setScoreActual(sc - 1)}
                style={{ width:56, height:56, borderRadius:"50%", border:`2px solid ${D.border}`, background:"transparent", color:D.text, fontSize:30, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>−</button>
              <div style={{ textAlign:"center" }}>
                <div style={{ fontSize:72, fontWeight:900, color:D.gold, lineHeight:1 }}>{sc}</div>
                <div style={{ fontSize:16, fontWeight:700, color:diffColor }}>{diffLabel}</div>
              </div>
              <button onClick={() => setScoreActual(sc + 1)}
                style={{ width:56, height:56, borderRadius:"50%", border:`2px solid ${D.border}`, background:"transparent", color:D.text, fontSize:30, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center" }}>+</button>
            </div>
            <div style={{ display:"flex", gap:8 }}>
              {[-1,0,1,2].map(delta => {
                const val = par + delta;
                const label = delta===-1?"Birdie":delta===0?"Par":delta===1?"Bogey":"+2";
                const sel = sc === val;
                return (
                  <button key={delta} onClick={() => setScoreActual(val)}
                    style={{ padding:"7px 12px", borderRadius:20, border:`1px solid ${sel?D.gold:D.border}`, background:sel?`${D.gold}22`:"transparent", color:sel?D.gold:D.textSub, fontSize:11, fontWeight:sel?700:400, cursor:"pointer" }}>
                    {label} ({val})
                  </button>
                );
              })}
            </div>
          </div>

          <div style={{ display:"flex", justifyContent:"space-between", background:D.surface, borderRadius:12, padding:"10px 16px" }}>
            <div style={{ fontSize:12, color:D.textSub }}>Total acumulado</div>
            <div style={{ fontSize:16, fontWeight:800, color:D.text }}>
              {totalActivo > 0 ? totalActivo : "—"} <span style={{ fontSize:12, color:D.textSub }}>golpes</span>
            </div>
          </div>

          <div style={{ display:"flex", gap:10 }}>
            <button onClick={irAnterior} disabled={hoyoActual === 0}
              style={{ flex:1, padding:"12px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:hoyoActual===0?D.border:D.textSub, fontSize:14, cursor:hoyoActual===0?"default":"pointer" }}>
              ‹ Anterior
            </button>
            <button onClick={irSiguiente}
              style={{ flex:2, padding:"12px", border:"none", borderRadius:12, background:`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:14, fontWeight:800, cursor:"pointer" }}>
              {hoyoActual < nHoles - 1 ? `Hoyo ${hoyoReal(hoyoActual + 1)} ›` : "✓ Terminar ronda"}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ── FASE: RESUMEN ──
  // Calcular brutos por jugador
  const brutosPorJugador = jugadoresRonda.map((_, ji) =>
    (scores[ji] || []).reduce((a,b) => a+(b??parsOrden[0]??4), 0)
  );
  const brutoFinal = brutosPorJugador[0] || 0; // jugador propio (idx 0)
  const diffFinal  = brutoFinal - parTotal;
  const diffFinalStr = diffFinal === 0 ? "Par" : diffFinal > 0 ? `+${diffFinal}` : String(diffFinal);
  const hcEfFinal  = nHoles <= 9 ? Math.ceil((jugador.hc||0)/2) : (jugador.hc||0);
  const netoFinal  = brutoFinal - hcEfFinal;
  const esGrupoRes = jugadoresRonda.length > 1;

  if (guardado) return (
    <div style={{ ...appSt, display:"flex", alignItems:"center", justifyContent:"center" }}>
      <div style={{ textAlign:"center", padding:32 }}>
        <div style={{ fontSize:56 }}>✅</div>
        <div style={{ fontSize:18, fontWeight:800, color:"#2ecc71", marginTop:12 }}>¡Ronda guardada!</div>
        <div style={{ fontSize:13, color:D.textSub, marginTop:8 }}>Actualizando historial y WHS…</div>
      </div>
    </div>
  );

  return (
    <div style={appSt}>
      <div style={{ padding:"16px 16px 80px" }}>
        {/* Header resumen */}
        <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:20 }}>
          <button onClick={() => setFase(FASE.JUGANDO)} style={{ border:"none", background:"transparent", color:D.gold, fontSize:22, cursor:"pointer" }}>‹</button>
          <div style={{ fontSize:18, fontWeight:800, color:D.gold }}>Resumen de ronda</div>
        </div>

        {/* Tarjeta resultado propio */}
        <div style={{ background:D.surface, border:`2px solid ${D.gold}55`, borderRadius:16, padding:"20px", marginBottom:16, textAlign:"center" }}>
          <div style={{ fontSize:13, color:D.textSub }}>{campoConfig.nombre} · {nHoles} hoyos{esGrupoRes ? ` · ${grupoSel?.nombre}` : ""}</div>
          <div style={{ fontSize:60, fontWeight:900, color:D.gold, lineHeight:1.1, marginTop:8 }}>{brutoFinal}</div>
          <div style={{ fontSize:20, fontWeight:700, color: diffFinal<=0?"#2ecc71":D.gold, marginTop:4 }}>{diffFinalStr} · Par {parTotal}</div>
          <div style={{ fontSize:13, color:D.textSub, marginTop:8 }}>Neto: {netoFinal} (HC {hcEfFinal})</div>
        </div>

        {/* Tarjeta hoyo por hoyo del jugador propio */}
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px", marginBottom:16 }}>
          <div style={{ fontSize:12, fontWeight:700, color:D.textSub, marginBottom:10 }}>TARJETA — {jugador.name}</div>
          <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr 1fr", gap:"6px 0", fontSize:12 }}>
            <div style={{ color:D.textSub, fontWeight:700 }}>Hoyo</div>
            <div style={{ color:D.textSub, fontWeight:700, textAlign:"center" }}>Par</div>
            <div style={{ color:D.textSub, fontWeight:700, textAlign:"center" }}>Score</div>
            <div style={{ color:D.textSub, fontWeight:700, textAlign:"center" }}>+/−</div>
            {Array.from({length: nHoles}, (_, i) => {
              const s   = scores[0]?.[i] ?? parsOrden[i];
              const p   = parsOrden[i];
              const d   = s - p;
              const col = d < 0 ? "#2ecc71" : d === 0 ? D.textSub : D.gold;
              return [
                <div key={`h${i}`} style={{ padding:"4px 0", borderBottom:`1px solid ${D.border}33` }}>{hoyoReal(i)}</div>,
                <div key={`p${i}`} style={{ textAlign:"center", padding:"4px 0", borderBottom:`1px solid ${D.border}33` }}>{p}</div>,
                <div key={`s${i}`} style={{ textAlign:"center", padding:"4px 0", borderBottom:`1px solid ${D.border}33`, fontWeight:700, color:D.gold }}>{s}</div>,
                <div key={`d${i}`} style={{ textAlign:"center", padding:"4px 0", borderBottom:`1px solid ${D.border}33`, color:col, fontWeight:600 }}>{d===0?"—":d>0?`+${d}`:d}</div>,
              ];
            })}
          </div>
        </div>

        {/* Tabla resumen de todos los jugadores (modo grupo) */}
        {esGrupoRes && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px", marginBottom:16 }}>
            <div style={{ fontSize:12, fontWeight:700, color:D.textSub, marginBottom:10 }}>RESULTADOS DEL GRUPO</div>
            {jugadoresRonda.map((jug, ji) => {
              const bruto = brutosPorJugador[ji];
              const hcEf = nHoles <= 9 ? Math.ceil((jug.hc||0)/2) : (jug.hc||0);
              const neto = bruto - hcEf;
              const diff2 = bruto - parTotal;
              return (
                <div key={jug.id} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"8px 0", borderBottom:`1px solid ${D.border}33` }}>
                  <div>
                    <div style={{ fontSize:13, fontWeight:ji===0?700:400, color:ji===0?D.gold:D.text }}>{jug.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>HC {jug.hc||0}</div>
                  </div>
                  <div style={{ textAlign:"right" }}>
                    <div style={{ fontSize:15, fontWeight:700, color:D.gold }}>{bruto}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>Neto {neto} ({diff2>=0?"+":""}{diff2})</div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Botón guardar */}
        <button onClick={guardarRonda} disabled={guardando}
          style={{ width:"100%", padding:"14px", border:"none", borderRadius:12, background:guardando?"#555":`linear-gradient(135deg,${D.gold},#B8860B)`, color:"#000", fontSize:15, fontWeight:800, cursor:guardando?"default":"pointer" }}>
          {guardando ? "Guardando…" : "💾 Guardar ronda"}
        </button>
        <button onClick={onCancelar} style={{ width:"100%", marginTop:10, padding:"12px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
          Descartar ronda
        </button>
      </div>
    </div>
  );
}

// ─── JUGADOR SALIDA GRUPAL ────────────────────────────────────────────────────
function JugadorSalidaGrupalScreen({ jugador, appStyle, onVolver, onIniciarSalida }) {
  const [grupos, setGrupos] = React.useState([]);
  const [grupoSel, setGrupoSel] = React.useState(null);
  const [paso, setPaso] = React.useState(1); // 1=grupo, 2=jugadores, 3=config
  const [loading, setLoading] = React.useState(true);
  // Jugadores seleccionados para jugar (paso 2)
  const [jugadoresSel, setJugadoresSel] = React.useState(new Set());
  // Configuración de la ronda (paso 3)
  const [campo, setCampo] = React.useState("huerta");
  const [nHoles, setNHoles] = React.useState(9);
  const [hoyoSalida, setHoyoSalida] = React.useState(1);
  const [conApuestas, setConApuestas] = React.useState(false);
  const [dirJugadores, setDirJugadores] = React.useState([]);

  React.useEffect(() => {
    // Cargar grupos donde el jugador es miembro
    get(clubRef("grupos")).then(snap => {
      if (!snap.exists()) { setLoading(false); return; }
      const lista = Object.entries(snap.val()).map(([k, g]) => ({ ...g, _key: k }));
      const idNum = parseInt(String(jugador.id).replace(/\D/g,""), 10);
      const miGrupos = lista.filter(g => {
        if (!g.miembros) return false;
        if (g.creadorId === jugador.id) return true;
        return Object.keys(g.miembros).some(k =>
          String(k) === String(jugador.id) || parseInt(String(k).replace(/\D/g,""), 10) === idNum
        );
      });
      setGrupos(miGrupos);
      if (miGrupos.length === 1) setGrupoSel(miGrupos[0]);
      setLoading(false);
    }).catch(() => setLoading(false));
    // Cargar directorio para obtener HCs actualizados
    get(clubRef("directorio")).then(snap => {
      if (snap.exists()) setDirJugadores(snap.val().players || []);
    }).catch(() => {});
  }, [jugador.id]);

  // Obtener lista completa de miembros del grupo con HC actualizado
  const getMiembros = (grupo) => {
    if (!grupo?.miembros) return [];
    return Object.entries(grupo.miembros)
      .filter(([, m]) => m.estado === "activo" || m.estado == null)
      .map(([id, m]) => {
        const idNum = parseInt(String(id).replace(/\D/g,""), 10);
        const dirEntry = dirJugadores.find(d =>
          String(d.id) === String(id) ||
          parseInt(String(d.id||"").replace(/\D/g,""), 10) === idNum ||
          d.nombre === m.nombre || d.name === m.nombre
        );
        const hc = dirEntry?.hc ?? dirEntry?.handicap ?? m.hc ?? 0;
        return { id, name: m.nombre || id, hc: Number(hc), opts: { score:true, marcas:true, tarjetas:true } };
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  };

  // Cuando se selecciona grupo, preseleccionar todos sus miembros
  const seleccionarGrupo = (g) => {
    setGrupoSel(g);
    const miembros = getMiembros(g);
    setJugadoresSel(new Set(miembros.map(m => m.id)));
  };

  const handleIniciar = () => {
    if (!grupoSel) return;
    const todosM = getMiembros(grupoSel);
    const players = todosM.filter(m => jugadoresSel.has(m.id));
    if (players.length < 1) return;
    const cfg = {
      nombre: grupoSel.nombre,
      grupoNombre: grupoSel.nombre,
      grupoId: grupoSel._key || grupoSel.id,
      campo, nHoles, hoyoSalida,
      apuesta: conApuestas ? DEFAULT_APUESTA : 0,
      marcaVal: conApuestas ? DEFAULT_MARCA_VAL : 0,
      tarjetaVal: conApuestas ? DEFAULT_TARJETA_VAL : 0,
      playersPreasignados: players,
    };
    onIniciarSalida(cfg);
  };

  const camposDisponibles = Object.keys(CAMPOS);
  const maxHoyo = (CAMPOS[campo]?.pares?.length || 18);

  if (loading) return (
    <div style={{ ...appStyle, display:"flex", alignItems:"center", justifyContent:"center", minHeight:"100vh" }}>
      <div style={{ color:D.textSub }}>Cargando grupos…</div>
    </div>
  );

  // ── Paso 1: Seleccionar grupo ──
  const renderPaso1 = () => (
    <div style={{ display:"flex", flexDirection:"column", gap:16 }}>
      <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>¿Con qué grupo juegas hoy?</div>
      {grupos.length === 0 ? (
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:20, textAlign:"center" }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🤝</div>
          <div style={{ fontSize:14, color:D.text, fontWeight:700, marginBottom:6 }}>No perteneces a ningún grupo</div>
          <div style={{ fontSize:12, color:D.textSub }}>Pide al administrador que te agregue a un grupo, o crea uno desde la pestaña de Grupos.</div>
        </div>
      ) : (
        <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
          {grupos.map(g => {
            const sel = grupoSel?._key === g._key;
            const miembros = g.miembros ? Object.values(g.miembros).filter(m => m.estado === "activo" || m.estado == null) : [];
            return (
              <button key={g._key} onClick={() => seleccionarGrupo(g)}
                style={{ display:"flex", alignItems:"center", gap:12, padding:"14px 16px", border:`2px solid ${sel?"#4FC3F7":"#4FC3F733"}`, borderRadius:14, background:sel?"#001A2A":"transparent", cursor:"pointer", textAlign:"left", width:"100%" }}>
                <div style={{ fontSize:26 }}>🤝</div>
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:15, fontWeight:700, color:sel?"#4FC3F7":D.text }}>{g.nombre}</div>
                  <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
                    {miembros.length} miembros · {miembros.map(m => m.nombre).filter(Boolean).slice(0,3).join(", ")}{miembros.length > 3 ? `…` : ""}
                  </div>
                </div>
                {sel && <div style={{ fontSize:18, color:"#4FC3F7" }}>✓</div>}
              </button>
            );
          })}
        </div>
      )}
      {grupoSel && (
        <button onClick={() => setPaso(2)}
          style={{ padding:"15px", border:"none", borderRadius:14, background:`linear-gradient(135deg,#0078A8,#005F87)`, color:"#fff", fontSize:16, fontWeight:800, cursor:"pointer" }}>
          Continuar con {grupoSel.nombre} →
        </button>
      )}
    </div>
  );

  // ── Paso 2: Seleccionar jugadores ──
  const renderPaso2 = () => {
    const miembros = getMiembros(grupoSel);
    const nSel = jugadoresSel.size;
    return (
      <div style={{ display:"flex", flexDirection:"column", gap:14 }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>¿Quiénes juegan hoy?</div>
          <div style={{ fontSize:12, color:"#4FC3F7", fontWeight:700 }}>{nSel} seleccionados</div>
        </div>
        {/* Botones rápidos */}
        <div style={{ display:"flex", gap:8 }}>
          <button onClick={() => setJugadoresSel(new Set(miembros.map(m => m.id)))}
            style={{ flex:1, padding:"8px", border:`1px solid #4FC3F755`, borderRadius:10, background:"#4FC3F711", color:"#4FC3F7", fontSize:12, fontWeight:700, cursor:"pointer" }}>
            Todos ({miembros.length})
          </button>
          <button onClick={() => setJugadoresSel(new Set())}
            style={{ flex:1, padding:"8px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:12, cursor:"pointer" }}>
            Ninguno
          </button>
        </div>
        {/* Lista de miembros */}
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, overflow:"hidden" }}>
          {miembros.map((m, idx) => {
            const sel = jugadoresSel.has(m.id);
            return (
              <div key={m.id} onClick={() => {
                const s = new Set(jugadoresSel);
                sel ? s.delete(m.id) : s.add(m.id);
                setJugadoresSel(s);
              }} style={{ display:"flex", alignItems:"center", gap:12, padding:"12px 14px", borderBottom: idx < miembros.length-1 ? `1px solid ${D.border}` : "none", cursor:"pointer", background: sel ? "#4FC3F708" : "transparent" }}>
                <div style={{ width:24, height:24, borderRadius:7, border:`2px solid ${sel?"#4FC3F7":D.border}`, background:sel?"#4FC3F722":"transparent", display:"flex", alignItems:"center", justifyContent:"center", fontSize:13, color:"#4FC3F7", fontWeight:800, flexShrink:0 }}>
                  {sel ? "✓" : ""}
                </div>
                <Avatar name={m.name} id={m.id} size={32} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:14, fontWeight:700, color:sel?"#4FC3F7":D.text }}>{m.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>HC {m.hc}</div>
                </div>
              </div>
            );
          })}
        </div>
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={() => setPaso(1)}
            style={{ flex:1, padding:"13px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
            ← Volver
          </button>
          <button onClick={() => nSel >= 1 && setPaso(3)} disabled={nSel < 1}
            style={{ flex:2, padding:"14px", border:"none", borderRadius:12, background: nSel >= 1 ? `linear-gradient(135deg,#0078A8,#005F87)` : D.border, color:"#fff", fontSize:14, fontWeight:800, cursor: nSel >= 1 ? "pointer" : "default", opacity: nSel < 1 ? 0.5 : 1 }}>
            Configurar ronda ({nSel} jugadores) →
          </button>
        </div>
      </div>
    );
  };

  // ── Paso 3: Configurar la ronda ──
  const renderPaso3 = () => {
    const players = getMiembros(grupoSel).filter(m => jugadoresSel.has(m.id));
    return (
      <div style={{ display:"flex", flexDirection:"column", gap:18 }}>
        {/* Campo */}
        <div>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:8 }}>⛳ Campo</div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
            {camposDisponibles.map(c => (
              <button key={c} onClick={() => { setCampo(c); setHoyoSalida(1); }}
                style={{ padding:"10px 14px", border:`2px solid ${campo===c?D.gold:D.border}`, borderRadius:10, background:campo===c?D.goldDim:"transparent", color:campo===c?D.gold:D.text, fontSize:13, fontWeight:campo===c?800:600, cursor:"pointer", textTransform:"capitalize" }}>
                {CAMPOS[c]?.nombre || c}
              </button>
            ))}
          </div>
        </div>
        {/* Hoyos */}
        <div>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:8 }}>🏌️ Hoyos a jugar</div>
          <div style={{ display:"flex", gap:8 }}>
            {[9, 18].filter(n => n <= maxHoyo).map(n => (
              <button key={n} onClick={() => setNHoles(n)}
                style={{ flex:1, padding:"12px", border:`2px solid ${nHoles===n?D.gold:D.border}`, borderRadius:10, background:nHoles===n?D.goldDim:"transparent", color:nHoles===n?D.gold:D.text, fontSize:15, fontWeight:800, cursor:"pointer" }}>
                {n} hoyos
              </button>
            ))}
          </div>
        </div>
        {/* Hoyo de salida */}
        <div>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:8 }}>🚀 Hoyo de salida</div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {Array.from({ length: maxHoyo }, (_, i) => i + 1).map(h => (
              <button key={h} onClick={() => setHoyoSalida(h)}
                style={{ width:40, height:40, border:`2px solid ${hoyoSalida===h?D.gold:D.border}`, borderRadius:10, background:hoyoSalida===h?D.goldDim:"transparent", color:hoyoSalida===h?D.gold:D.text, fontSize:14, fontWeight:hoyoSalida===h?800:500, cursor:"pointer" }}>
                {h}
              </button>
            ))}
          </div>
        </div>
        {/* Apuestas */}
        <div>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:8 }}>💰 Apuestas</div>
          <div style={{ display:"flex", gap:10 }}>
            {[["Sin apuestas",false,D.textSub],["Con apuestas 💵",true,"#f39c12"]].map(([label,val,color]) => (
              <button key={String(val)} onClick={() => setConApuestas(val)}
                style={{ flex:1, padding:"12px 8px", border:`2px solid ${conApuestas===val?color:D.border}`, borderRadius:12, background:conApuestas===val?`${color}22`:"transparent", color:conApuestas===val?color:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                {conApuestas===val?"✓ ":""}{label}
              </button>
            ))}
          </div>
        </div>
        {/* Resumen jugadores */}
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"12px 14px" }}>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, marginBottom:8 }}>👥 {players.length} jugadores en esta ronda</div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
            {players.map(p => (
              <div key={p.id} style={{ display:"flex", alignItems:"center", gap:5, padding:"5px 10px", background:D.goldDim, border:`1px solid ${D.gold}44`, borderRadius:20 }}>
                <Avatar name={p.name} id={p.id} size={18} />
                <span style={{ fontSize:11, fontWeight:600, color:D.text }}>{p.name}</span>
                <span style={{ fontSize:10, color:D.textSub }}>HC {p.hc}</span>
              </div>
            ))}
          </div>
        </div>
        <div style={{ display:"flex", gap:10 }}>
          <button onClick={() => setPaso(2)}
            style={{ flex:1, padding:"13px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
            ← Volver
          </button>
          <button onClick={handleIniciar}
            style={{ flex:2, padding:"15px", border:"none", borderRadius:14, background:`linear-gradient(135deg,#0078A8,#005F87)`, color:"#fff", fontSize:16, fontWeight:800, cursor:"pointer" }}>
            🏌️ Iniciar ronda
          </button>
        </div>
      </div>
    );
  };

  const pasoLabels = ["","Selecciona grupo","Elige jugadores","Configura ronda"];

  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", minHeight:"100vh" }}>
      {/* Header */}
      <div style={{ background:`linear-gradient(135deg,#001A2A,#00263A)`, padding:"20px 16px 14px", borderBottom:`1px solid #4FC3F733` }}>
        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
          <button onClick={paso === 1 ? onVolver : () => setPaso(p => p - 1)}
            style={{ background:"none", border:"none", color:"#4FC3F7", fontSize:22, cursor:"pointer", padding:"0 4px" }}>{"<"}</button>
          <div style={{ fontSize:26 }}>🤝</div>
          <div>
            <div style={{ fontSize:18, fontWeight:800, color:"#4FC3F7" }}>Única Salida Grupal</div>
            <div style={{ fontSize:12, color:D.textSub }}>Paso {paso} de 3 · {pasoLabels[paso]}</div>
          </div>
        </div>
        <div style={{ marginTop:10, height:3, background:"#4FC3F722", borderRadius:2 }}>
          <div style={{ height:"100%", width:`${(paso/3)*100}%`, background:"#4FC3F7", borderRadius:2, transition:"width 0.3s" }} />
        </div>
      </div>
      <div style={{ flex:1, padding:"20px 16px 40px", overflowY:"auto" }}>
        {paso === 1 && renderPaso1()}
        {paso === 2 && renderPaso2()}
        {paso === 3 && renderPaso3()}
      </div>
    </div>
  );
}

// ─── ESTADÍSTICAS PANEL (jugador fijo, sin selector) ─────────────────────────
function EstadisticasJugadorPanel({ jugador, todasRondas, loading, ricData }) {
  const [nRondas, setNRondas]       = React.useState(10);
  const [campoFiltro, setCampoFiltro] = React.useState("todos");
  const [rondaExpandida, setRondaExpandida] = React.useState(null);

  // Extraer el número numérico del ID del jugador para comparación flexible
  const jugIdNum = parseInt(String(jugador.id).replace(/\D/g,""), 10);

  // Filtrar TODAS las rondas donde aparece este jugador (por ID o por nombre)
  const misRondas = React.useMemo(() => {
    return todasRondas
      .filter(r => {
        // Por playerIds (formato H19-XXXXXX o número)
        if (r.playerIds) {
          const found = r.playerIds.some(pid => {
            const pidNum = parseInt(String(pid).replace(/\D/g,""), 10);
            return String(pid) === String(jugador.id) || pidNum === jugIdNum;
          });
          if (found) return true;
        }
        // Por nombre como fallback
        if (r.playerNames) return r.playerNames.includes(jugador.name);
        if (r.jugadores) {
          const jugsArr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores);
          return jugsArr.some(j => j.nombre === jugador.name || j.name === jugador.name);
        }
        return false;
      })
      .sort((a,b) => (b.fechaTs||0) - (a.fechaTs||0));
  }, [todasRondas, jugador.id, jugador.name, jugIdNum]);

  // Índice del jugador en cada ronda (flexible)
  const getIdx = (r) => {
    if (r.playerIds) {
      const i = r.playerIds.findIndex(pid => {
        const pidNum = parseInt(String(pid).replace(/\D/g,""), 10);
        return String(pid) === String(jugador.id) || pidNum === jugIdNum;
      });
      if (i >= 0) return i;
    }
    if (r.playerNames) {
      const i = r.playerNames.indexOf(jugador.name);
      if (i >= 0) return i;
    }
    if (r.jugadores) {
      const arr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores);
      return arr.findIndex(j => j.nombre === jugador.name || j.name === jugador.name);
    }
    return -1;
  };

  const getBruto = (r) => {
    const pi = getIdx(r);
    if (pi < 0) return null;
    const jugsArr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores||{});
    return jugsArr[pi]?.bruto
      ?? (r.scoresPorHoyo?.[pi]?.reduce((a,b) => a+(b||0), 0) || null)
      ?? r.totalScores?.[pi]
      ?? null;
  };

  const todosCampos = [...new Set(misRondas.map(r=>r.campo).filter(Boolean))].sort();

  // Rondas filtradas para cálculo
  const rondasFiltradas = React.useMemo(() => {
    let rds = misRondas;
    if (campoFiltro !== "todos") rds = rds.filter(r => r.campo === campoFiltro);
    return rds.slice(0, nRondas);
  }, [misRondas, campoFiltro, nRondas]);

  // WHS directo usando motor existente
  const whsRes = React.useMemo(() => {
    if (todasRondas.length === 0) return null;
    try { return whs_resumenJugador(jugador.name, todasRondas, jugador.id); } catch(e) { return null; }
  }, [todasRondas, jugador.name, jugador.id]);
  const whsHI = whsRes?.hiEstablecido ? whsRes.currentHI : null;

  // Calcular stats
  const stats = React.useMemo(() => {
    const conBruto = rondasFiltradas.map(r => {
      const pi = getIdx(r);
      const arr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores||{});
      const hc = arr[pi]?.hc ?? jugador.hc ?? 0;
      const fecha = r.fecha || (r.fechaTs ? new Date(r.fechaTs).toLocaleDateString("es-MX",{day:"2-digit",month:"short",year:"2-digit"}) : null);
      // Marcas de este jugador en esta ronda
      const marcasArr = Array.isArray(r.marcas) ? r.marcas : Object.values(r.marcas||{});
      const marcasJugador = {};
      marcasArr.forEach((h, hi) => {
        if (!h || pi < 0) return;
        const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
        const hData = {};
        MARCAS_MULTI.forEach(mk => { if (multi[pi]?.[mk.key]) hData[mk.key] = true; });
        if (h.oyes === pi) hData["oyes"] = true;
        if (h.regulation === pi) hData["regulation"] = true;
        if (Object.keys(hData).length > 0) marcasJugador[hi] = hData;
      });
      return { bruto: getBruto(r), hc, fecha, campo: r.campo, nHoles: r.nHoles||9, pars: r.pars, scores: r.scoresPorHoyo?.[pi], marcasJugador, playerOptsArr: r.playerOptsArr, piIdx: pi, tarjetasRonda: r.tarjetas||null };
    }).filter(r => r.bruto != null && r.bruto > 0);
    if (conBruto.length === 0) return null;
    const brutos = conBruto.map(r=>r.bruto);
    const promBruto = Math.round(brutos.reduce((a,b)=>a+b,0)/brutos.length*10)/10;
    const promNeto  = Math.round(conBruto.map(r=>r.bruto-r.hc).reduce((a,b)=>a+b,0)/conBruto.length*10)/10;
    const mejorBruto = Math.min(...brutos);
    const peorBruto  = Math.max(...brutos);
    const diffs = conBruto.map(r => {
      const par = r.pars ? r.pars.reduce((a,b)=>a+b,0) : (r.nHoles===9?29:58);
      return r.bruto - par;
    }).sort((a,b)=>a-b);
    const nBest = Math.max(1, Math.floor(diffs.length*0.4));
    const hcSugerido = Math.round(diffs.slice(0,nBest).reduce((a,b)=>a+b,0)/nBest);
    const evolucion = [...conBruto].reverse();
    const porCampo = {};
    conBruto.forEach(r => {
      if (!r.campo) return;
      if (!porCampo[r.campo]) porCampo[r.campo] = [];
      porCampo[r.campo].push(r.bruto);
    });
    // Marcas totales
    const marcaConteos = {};
    MARCAS_MULTI.forEach(mk => { marcaConteos[mk.key] = 0; });
    marcaConteos["oyes"] = 0; marcaConteos["regulation"] = 0;
    let marcaPtsTotales = 0;
    conBruto.forEach(r => {
      const opts = r.playerOptsArr?.[r.piIdx];
      if (opts?.marcas === false) return;
      Object.values(r.marcasJugador||{}).forEach(hData => {
        [...MARCAS_MULTI, {key:"oyes",pts:1},{key:"regulation",pts:1}].forEach(mk => {
          if (hData[mk.key]) { marcaConteos[mk.key]++; marcaPtsTotales += mk.pts; }
        });
      });
    });
    const avgMarcaPts = conBruto.length > 0 ? Math.round(marcaPtsTotales / conBruto.length * 10) / 10 : 0;
    // Tarjetas totales
    const tarjetaConteos = {};
    TARJETAS.forEach(t => { tarjetaConteos[t.key] = 0; });
    let tarjetaTotal = 0;
    conBruto.forEach(r => {
      const opts = r.playerOptsArr?.[r.piIdx];
      if (opts?.tarjetas === false) return;
      const pi = r.piIdx;
      const tObj = r.tarjetasRonda || {};
      TARJETAS.forEach(t => {
        const val = tObj[t.key];
        if (t.key === "peorscore") {
          if (Array.isArray(val) ? val.includes(pi) : val === pi) { tarjetaConteos[t.key]++; tarjetaTotal++; }
        } else {
          if (val === pi) { tarjetaConteos[t.key]++; tarjetaTotal++; }
        }
      });
    });
    const avgTarjetas = conBruto.length > 0 ? Math.round(tarjetaTotal / conBruto.length * 10) / 10 : 0;
    return { promBruto, promNeto, mejorBruto, peorBruto, hcSugerido, evolucion, porCampo, nRondasConScore: conBruto.length, hcActual: conBruto[0]?.hc, marcaConteos, marcaPtsTotales, avgMarcaPts, tarjetaConteos, tarjetaTotal, avgTarjetas };
  }, [rondasFiltradas]);

  if (loading) return <div style={{ textAlign:"center", color:D.textSub, padding:40 }}>Cargando estadísticas…</div>;

  if (misRondas.length === 0) return (
    <div style={{ textAlign:"center", padding:40 }}>
      <div style={{ fontSize:40, marginBottom:12 }}>📈</div>
      <div style={{ fontSize:15, fontWeight:700, color:D.text, marginBottom:8 }}>Sin estadísticas aún</div>
      <div style={{ fontSize:13, color:D.textSub }}>Juega tu primera ronda individual para ver tu evolución aquí.</div>
    </div>
  );

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      {/* Filtros */}
      <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"12px 14px", display:"flex", gap:12, flexWrap:"wrap", alignItems:"flex-end" }}>
        <div>
          <div style={{ fontSize:10, color:D.textSub, marginBottom:6, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>Últimas N rondas</div>
          <div style={{ display:"flex", gap:6 }}>
            {[5,10,15,20].map(n => (
              <button key={n} onClick={() => setNRondas(n)}
                style={{ padding:"6px 12px", border:`1px solid ${nRondas===n?D.gold:D.border}`, borderRadius:10, background:nRondas===n?`${D.gold}22`:"transparent", color:nRondas===n?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                {n}
              </button>
            ))}
          </div>
        </div>
        {todosCampos.length > 1 && (
          <div style={{ flex:1, minWidth:120 }}>
            <div style={{ fontSize:10, color:D.textSub, marginBottom:6, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>Campo</div>
            <select value={campoFiltro} onChange={e=>setCampoFiltro(e.target.value)}
              style={{ padding:"7px 10px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:12, width:"100%" }}>
              <option value="todos">Todos</option>
              {todosCampos.map(c => <option key={c} value={c}>{CAMPOS[c]?.nombre||c}</option>)}
            </select>
          </div>
        )}
      </div>

      {stats ? (<>
        {/* Métricas principales */}
        <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:10 }}>
          {[
            { label:"Promedio bruto", val:stats.promBruto, icon:"⛳", color:D.text },
            { label:"Promedio neto",  val:stats.promNeto,  icon:"🎯", color:D.text },
            { label:"Mejor ronda",   val:stats.mejorBruto, icon:"🏆", color:"#4CAF50" },
            { label:"Peor ronda",    val:stats.peorBruto,  icon:"😓", color:D.danger },
          ].map(({ label, val, icon, color }) => (
            <div key={label} style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 12px", textAlign:"center" }}>
              <div style={{ fontSize:20 }}>{icon}</div>
              <div style={{ fontSize:26, fontWeight:900, color, marginTop:4 }}>{val ?? "—"}</div>
              <div style={{ fontSize:10, color:D.textSub, marginTop:2 }}>{label}</div>
            </div>
          ))}
        </div>

        {/* HC y WHS */}
        <div style={{ background:`linear-gradient(135deg,#0D1A0D,#152015)`, border:`1px solid #4CAF5033`, borderRadius:12, padding:"14px 16px" }}>
          <div style={{ fontSize:12, color:"#4CAF50", fontWeight:700, marginBottom:10 }}>🎯 Handicap</div>
          <div style={{ display:"flex", gap:10 }}>
            <div style={{ flex:1, background:"rgba(255,255,255,0.05)", borderRadius:10, padding:"12px", textAlign:"center" }}>
              <div style={{ fontSize:10, color:D.textSub, marginBottom:4 }}>HC actual</div>
              <div style={{ fontSize:30, fontWeight:900, color:D.text }}>{stats.hcActual ?? jugador.hc ?? "—"}</div>
            </div>
            <div style={{ flex:1, background:"rgba(76,175,80,0.12)", border:`1px solid #4CAF5044`, borderRadius:10, padding:"12px", textAlign:"center" }}>
              <div style={{ fontSize:10, color:"#4CAF50", marginBottom:4 }}>HI WHS</div>
              <div style={{ fontSize:30, fontWeight:900, color:"#4CAF50" }}>{whsHI != null ? whsHI.toFixed(1) : "—"}</div>
              <div style={{ fontSize:9, color:D.textSub, marginTop:2 }}>World Handicap</div>
            </div>
          </div>
          {whsHI != null && stats.hcActual != null && Math.abs(whsHI - stats.hcActual) > 0.5 && (
            <div style={{ marginTop:10, padding:"8px 12px", background:"rgba(255,255,255,0.05)", borderRadius:8, fontSize:12, color:D.textSub }}>
              {whsHI < stats.hcActual
                ? `⬇️ WHS sugiere bajar HC de ${stats.hcActual} a ${Math.round(whsHI)}`
                : `⬆️ WHS sugiere subir HC de ${stats.hcActual} a ${Math.round(whsHI)}`}
            </div>
          )}
          {whsHI == null && (
            <div style={{ marginTop:8, fontSize:11, color:D.textSub }}>
              HI WHS no establecido — se necesitan 54 hoyos válidos
            </div>
          )}
        </div>

        {/* RIC */}
        {ricData && (() => {
          const confColor = ricData.confiabilidad==="alta"?"#4CAF50":ricData.confiabilidad==="media"?D.gold:D.textSub;
          const pesos = ricData.pesos || {};
          const componentes = [
            { label:"HC Interno", val:ricData.hiNorm,    pct:Math.round((pesos.hi||0)*100),    desc:"45% base" },
            { label:"WHC",        val:ricData.whcNorm,   pct:Math.round((pesos.whc||0)*100),   desc:"25% base" },
            { label:"Score",      val:ricData.scoreNorm, pct:Math.round((pesos.score||0)*100), desc:"20% base" },
            { label:"Dominancia", val:ricData.domNorm,   pct:Math.round((pesos.dom||0)*100),   desc:"10% base" },
          ];
          return (
            <div style={{ background:"#1A1500", border:`2px solid ${D.gold}55`, borderRadius:12, padding:"14px 16px" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"flex-start", marginBottom:12 }}>
                <div>
                  <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>🎯 Rating RIC</div>
                  <div style={{ fontSize:10, color:D.textSub }}>Rating Integral de Competitividad</div>
                  <div style={{ fontSize:10, color:confColor, marginTop:4, fontWeight:700 }}>
                    Confiabilidad {ricData.confiabilidad==="alta"?"Alta":ricData.confiabilidad==="media"?"Media":"Baja"}
                    {" · "}{ricData.nRondas} rondas · {ricData.nTorneos} torneos
                    {!ricData.whcValido && " · Provisional"}
                  </div>
                </div>
                <div style={{ fontSize:40, fontWeight:900, color:D.gold, lineHeight:1 }}>{ricData.ric}</div>
              </div>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8 }}>
                {componentes.map(c => (
                  <div key={c.label} style={{ background:"rgba(255,255,255,0.05)", borderRadius:10, padding:"10px 12px" }}>
                    <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
                      <div style={{ fontSize:11, color:D.textSub }}>{c.label}</div>
                      <div style={{ fontSize:9, color:D.textSub }}>{c.pct}%</div>
                    </div>
                    <div style={{ fontSize:22, fontWeight:900, color: c.val != null ? D.text : D.textSub }}>
                      {c.val != null ? c.val : "—"}
                    </div>
                    {c.val == null && (
                      <div style={{ fontSize:9, color:D.textSub, marginTop:2 }}>Sin datos</div>
                    )}
                  </div>
                ))}
              </div>
              {!ricData.whcValido && (
                <div style={{ marginTop:10, fontSize:10, color:D.textSub, padding:"6px 10px", background:"rgba(255,255,255,0.03)", borderRadius:8 }}>
                  WHC excluido — pesos redistribuidos temporalmente (HI 60% · Score 26.7% · Dom 13.3%). Se normalizará al completar 54 hoyos.
                </div>
              )}
            </div>
          );
        })()}

        {/* Marcas */}
        {stats.marcaPtsTotales > 0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
              <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>⭐ Marcas ({nRondas} rondas)</div>
              <div>
                <span style={{ fontSize:20, fontWeight:900, color:D.gold }}>{stats.marcaPtsTotales}</span>
                <span style={{ fontSize:11, color:D.textSub }}> pts · <span style={{ color:D.gold, fontWeight:700 }}>{stats.avgMarcaPts}</span> avg</span>
              </div>
            </div>
            <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
              {[...MARCAS_MULTI, {key:"oyes",label:"⛳ O'Yes",pts:1},{key:"regulation",label:"✅ Regulation",pts:1}]
                .filter(mk => stats.marcaConteos[mk.key] > 0)
                .map(mk => (
                  <div key={mk.key} style={{ padding:"5px 10px", background:D.bg, border:`1px solid ${D.border}`, borderRadius:10, fontSize:11 }}>
                    <span style={{ color:D.textSub }}>{mk.label}</span>
                    <span style={{ fontWeight:800, color:D.gold, marginLeft:4 }}>×{stats.marcaConteos[mk.key]}</span>
                    <span style={{ color:D.textDim||D.textSub, fontSize:10, marginLeft:3 }}>({stats.marcaConteos[mk.key]*mk.pts}pt{stats.marcaConteos[mk.key]*mk.pts!==1?"s":""})</span>
                  </div>
                ))
              }
            </div>
          </div>
        )}

        {/* Tarjetas */}
        {stats.tarjetaTotal > 0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px" }}>
            <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
              <div style={{ fontSize:12, fontWeight:700, color:"#E57373" }}>🃏 Tarjetas ({nRondas} rondas)</div>
              <div>
                <span style={{ fontSize:20, fontWeight:900, color:"#E57373" }}>{stats.tarjetaTotal}</span>
                <span style={{ fontSize:11, color:D.textSub }}> total · <span style={{ color:"#E57373", fontWeight:700 }}>{stats.avgTarjetas}</span> avg</span>
              </div>
            </div>
            <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
              {TARJETAS.filter(t => stats.tarjetaConteos[t.key] > 0).map(t => (
                <div key={t.key} style={{ padding:"5px 10px", background:D.bg, border:`1px solid ${D.border}`, borderRadius:10, fontSize:11 }}>
                  <span style={{ color:D.textSub }}>{t.label}</span>
                  <span style={{ fontWeight:800, color:"#E57373", marginLeft:4 }}>×{stats.tarjetaConteos[t.key]}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Promedio por campo */}
        {Object.keys(stats.porCampo).length > 0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px" }}>
            <div style={{ fontSize:12, fontWeight:700, color:D.gold, marginBottom:10 }}>⛳ Por campo</div>
            {Object.entries(stats.porCampo).map(([campo, brutos]) => {
              const prom = Math.round(brutos.reduce((a,b)=>a+b,0)/brutos.length*10)/10;
              const mejor = Math.min(...brutos);
              return (
                <div key={campo} style={{ paddingBottom:10, marginBottom:10, borderBottom:`1px solid ${D.border}44` }}>
                  <div style={{ display:"flex", justifyContent:"space-between", marginBottom:2 }}>
                    <div style={{ fontSize:13, fontWeight:700 }}>{CAMPOS[campo]?.nombre||campo}</div>
                    <div style={{ fontSize:14, fontWeight:900 }}>{prom} prom</div>
                  </div>
                  <div style={{ fontSize:11, color:D.textSub }}>Mejor: {mejor} · {brutos.length} ronda{brutos.length!==1?"s":""}</div>
                </div>
              );
            })}
          </div>
        )}

        {/* Gráfica de evolución */}
        {stats.evolucion.length >= 2 && (() => {
          const datos = stats.evolucion.filter(r => r.bruto != null);
          if (datos.length < 2) return null;
          const W=320, H=160, padL=36, padR=12, padT=16, padB=32;
          const minV = Math.min(...datos.map(r=>r.bruto))-2;
          const maxV = Math.max(...datos.map(r=>r.bruto))+2;
          const xStep = (W-padL-padR)/(datos.length-1);
          const yScale = (H-padT-padB)/(maxV-minV);
          const px = i => padL+i*xStep;
          const py = v => H-padB-(v-minV)*yScale;
          const prom = stats.promBruto;
          const poly = datos.map((r,i)=>px(i)+","+py(r.bruto)).join(" ");
          return (
            <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px" }}>
              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:8 }}>
                <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>📈 Evolución de scores</div>
                <div style={{ fontSize:11, color:D.textSub }}>Prom: {prom}</div>
              </div>
              <div style={{ overflowX:"auto" }}>
                <svg width={W} height={H} style={{ display:"block" }}>
                  {[0,1,2,3].map(i => {
                    const v = Math.round(minV+(maxV-minV)*i/3);
                    return (
                      <g key={i}>
                        <line x1={padL} y1={py(v)} x2={W-padR} y2={py(v)} stroke={D.border} strokeWidth="1"/>
                        <text x={padL-4} y={py(v)+4} textAnchor="end" fontSize="9" fill={D.textSub}>{v}</text>
                      </g>
                    );
                  })}
                  <line x1={padL} y1={py(prom)} x2={W-padR} y2={py(prom)} stroke={D.gold} strokeWidth="1" strokeDasharray="4,3" opacity="0.6"/>
                  <polyline points={poly} fill="none" stroke="#4CAF50" strokeWidth="2" strokeLinejoin="round"/>
                  {datos.map((r,i) => (
                    <g key={i}>
                      <circle cx={px(i)} cy={py(r.bruto)} r="4" fill="#4CAF50" stroke={D.surface} strokeWidth="2"/>
                      <text x={px(i)} y={H-padB+14} textAnchor="middle" fontSize="8" fill={D.textSub}>{r.fecha ? r.fecha.split("/").slice(0,2).join("/") : i+1}</text>
                      <text x={px(i)} y={py(r.bruto)-8} textAnchor="middle" fontSize="9" fontWeight="700" fill={D.text}>{r.bruto}</text>
                    </g>
                  ))}
                </svg>
              </div>
              <div style={{ display:"flex", gap:12, marginTop:4, fontSize:10, color:D.textSub }}>
                <span>── Scores</span>
                <span style={{ color:`${D.gold}99` }}>- - Promedio ({prom})</span>
              </div>
            </div>
          );
        })()}

        {/* Historial de rondas — interactivo */}
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 16px" }}>
          <div style={{ fontSize:12, fontWeight:700, color:D.gold, marginBottom:10 }}>📋 Historial de rondas ({stats.nRondasConScore})</div>
          {stats.evolucion.slice().reverse().map((r, i) => {
            const expanded = rondaExpandida === i;
            const scores = r.scores || [];
            const pars = r.pars || [];
            const nH = r.nHoles || scores.length || 9;
            const hoyos = Array.from({length: nH}, (_,h) => h);
            const front = scores.slice(0,9).reduce((a,b)=>a+(b||0),0);
            const back = nH > 9 ? scores.slice(9).reduce((a,b)=>a+(b||0),0) : null;
            const parFront = pars.slice(0,9).reduce((a,b)=>a+(b||0),0);
            const parBack = nH > 9 ? pars.slice(9).reduce((a,b)=>a+(b||0),0) : null;
            const hasMarcas = Object.keys(r.marcasJugador||{}).length > 0;
            return (
              <div key={i} style={{ borderBottom:`1px solid ${D.border}44` }}>
                <div onClick={() => setRondaExpandida(expanded ? null : i)}
                  style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"10px 0", cursor:"pointer" }}>
                  <div>
                    <div style={{ fontSize:12, fontWeight:700, color:D.text }}>{r.fecha||"Sin fecha"}{r.campo?` · ${CAMPOS[r.campo]?.nombre||r.campo}`:""}</div>
                    <div style={{ display:"flex", gap:8, marginTop:2 }}>
                      <span style={{ fontSize:10, color:D.textSub }}>HC {r.hc} · {nH} hoyos</span>
                      {hasMarcas && <span style={{ fontSize:10, color:D.gold }}>⭐ marcas</span>}
                    </div>
                  </div>
                  <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                    <div style={{ textAlign:"right" }}>
                      <div style={{ fontSize:18, fontWeight:900, color:D.gold }}>{r.bruto}</div>
                      <div style={{ fontSize:10, color:D.textSub }}>golpes</div>
                    </div>
                    <div style={{ fontSize:12, color:D.textSub, transition:"transform 0.2s", transform:expanded?"rotate(90deg)":"rotate(0deg)" }}>▶</div>
                  </div>
                </div>
                {expanded && (
                  <div style={{ paddingBottom:12 }}>
                    {scores.length > 0 ? (
                      <div style={{ overflowX:"auto" }}>
                        <table style={{ borderCollapse:"collapse", fontSize:11, width:"100%", minWidth: nH > 9 ? 480 : 260 }}>
                          <thead>
                            <tr>
                              <td style={{ padding:"4px 6px", color:D.textSub, fontWeight:700, background:D.bg, borderRadius:"6px 0 0 0" }}>Hoyo</td>
                              {hoyos.slice(0,Math.min(9,nH)).map(h => (
                                <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub, background:D.bg, fontWeight:600 }}>{h+1}</td>
                              ))}
                              {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.bg, fontWeight:800 }}>OUT</td>}
                              {nH > 9 && hoyos.slice(9).map(h => (
                                <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub, background:D.bg, fontWeight:600 }}>{h+1}</td>
                              ))}
                              {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.bg, fontWeight:800 }}>IN</td>}
                              <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.bg, fontWeight:800, borderRadius:"0 6px 0 0" }}>TOT</td>
                            </tr>
                          </thead>
                          <tbody>
                            {pars.length > 0 && (
                              <tr>
                                <td style={{ padding:"4px 6px", color:D.textSub, fontSize:10 }}>Par</td>
                                {hoyos.slice(0,Math.min(9,nH)).map(h => (
                                  <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub }}>{pars[h]||"-"}</td>
                                ))}
                                {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{parFront}</td>}
                                {nH > 9 && hoyos.slice(9).map(h => (
                                  <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub }}>{pars[h]||"-"}</td>
                                ))}
                                {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{parBack}</td>}
                                <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{pars.reduce((a,b)=>a+(b||0),0)}</td>
                              </tr>
                            )}
                            <tr>
                              <td style={{ padding:"4px 6px", color:D.text, fontWeight:700 }}>Score</td>
                              {hoyos.slice(0,Math.min(9,nH)).map(h => {
                                const s = scores[h]; const p = pars[h];
                                const diff = p ? s - p : null;
                                const bg = diff===null?"transparent":diff<=-2?"#FFD70033":diff===-1?"#4CAF5033":diff===0?"transparent":diff===1?"#FF980033":"#F4433633";
                                const col = diff===null?D.text:diff<=-2?D.gold:diff===-1?"#4CAF50":diff===0?D.text:diff===1?"#FF9800":D.danger;
                                return <td key={h} style={{ padding:"3px 5px", textAlign:"center", fontWeight:800, color:col, background:bg, borderRadius:4 }}>{s??"-"}</td>;
                              })}
                              {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.text, fontWeight:800 }}>{front||"-"}</td>}
                              {nH > 9 && hoyos.slice(9).map(h => {
                                const s = scores[h]; const p = pars[h];
                                const diff = p ? s - p : null;
                                const bg = diff===null?"transparent":diff<=-2?"#FFD70033":diff===-1?"#4CAF5033":diff===0?"transparent":diff===1?"#FF980033":"#F4433633";
                                const col = diff===null?D.text:diff<=-2?D.gold:diff===-1?"#4CAF50":diff===0?D.text:diff===1?"#FF9800":D.danger;
                                return <td key={h} style={{ padding:"3px 5px", textAlign:"center", fontWeight:800, color:col, background:bg, borderRadius:4 }}>{s??"-"}</td>;
                              })}
                              {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.text, fontWeight:800 }}>{back||"-"}</td>}
                              <td style={{ padding:"4px 5px", textAlign:"center", fontWeight:900, color:D.text, fontSize:13 }}>{r.bruto??"-"}</td>
                            </tr>
                            {hasMarcas && (
                              <tr>
                                <td style={{ padding:"4px 6px", color:D.gold, fontSize:10, fontWeight:700 }}>⭐</td>
                                {hoyos.slice(0,Math.min(9,nH)).map(h => {
                                  const hd = r.marcasJugador[h];
                                  const labels = hd ? [...MARCAS_MULTI,{key:"oyes"},{key:"regulation"}].filter(mk=>hd[mk.key]).map(mk=>mk.key==="holeinone"?"HIO":mk.key==="eagle"?"Egl":mk.key==="birdie"?"Bir":mk.key==="holeout"?"HO":mk.key==="sandy"?"Sdy":mk.key==="oyes"?"O'Y":"Reg") : [];
                                  return <td key={h} style={{ padding:"2px 3px", textAlign:"center", fontSize:9, color:D.gold, fontWeight:700 }}>{labels.join(" ")}</td>;
                                })}
                                {nH > 9 && <td></td>}
                                {nH > 9 && hoyos.slice(9).map(h => {
                                  const hd = r.marcasJugador[h];
                                  const labels = hd ? [...MARCAS_MULTI,{key:"oyes"},{key:"regulation"}].filter(mk=>hd[mk.key]).map(mk=>mk.key==="holeinone"?"HIO":mk.key==="eagle"?"Egl":mk.key==="birdie"?"Bir":mk.key==="holeout"?"HO":mk.key==="sandy"?"Sdy":mk.key==="oyes"?"O'Y":"Reg") : [];
                                  return <td key={h} style={{ padding:"2px 3px", textAlign:"center", fontSize:9, color:D.gold, fontWeight:700 }}>{labels.join(" ")}</td>;
                                })}
                                {nH > 9 && <td></td>}
                                <td></td>
                              </tr>
                            )}
                          </tbody>
                        </table>
                        <div style={{ display:"flex", gap:8, marginTop:8, fontSize:10, color:D.textSub, flexWrap:"wrap" }}>
                          <span style={{ color:D.gold }}>🟡 Eagle-</span>
                          <span style={{ color:"#4CAF50" }}>🟢 Birdie</span>
                          <span style={{ color:"#FF9800" }}>🟠 Bogey</span>
                          <span style={{ color:D.danger }}>🔴 Doble+</span>
                        </div>
                      </div>
                    ) : (
                      <div style={{ fontSize:11, color:D.textSub, fontStyle:"italic", padding:"4px 0" }}>Scorecard no disponible para esta ronda</div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </>) : (
        <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>
          No hay rondas con score registrado en este filtro.
        </div>
      )}
    </div>
  );
}

// ─── JUGADOR PERFIL TAB (con cambio de NIP) ───────────────────────────────────
function JugadorPerfilTab({ jugador, onEditarPerfil, whsEstablecido, whsHI, whsHoyos, onJugadorActualizado, ricData }) {
  const [showCambiarNip, setShowCambiarNip] = React.useState(false);
  const [nipActual, setNipActual]   = React.useState("");
  const [nipNuevo, setNipNuevo]     = React.useState("");
  const [nipConfirm, setNipConfirm] = React.useState("");
  const [nipMsg, setNipMsg]         = React.useState(null); // {ok, texto}
  const [nipLoading, setNipLoading] = React.useState(false);

  const handleCambiarNip = async () => {
    setNipMsg(null);
    if (nipNuevo.length < 4) { setNipMsg({ ok:false, texto:"El nuevo NIP debe tener al menos 4 dígitos." }); return; }
    if (nipNuevo !== nipConfirm) { setNipMsg({ ok:false, texto:"Los NIPs nuevos no coinciden." }); return; }
    setNipLoading(true);
    try {
      // Verificar NIP actual
      const hashActual = await hashNIP(nipActual, CLUB_H19_ID, jugador.id);
      if (hashActual !== jugador.nipHash) {
        setNipMsg({ ok:false, texto:"NIP actual incorrecto." });
        setNipLoading(false); return;
      }
      // Guardar nuevo NIP
      const hashNuevo = await hashNIP(nipNuevo, CLUB_H19_ID, jugador.id);
      const dirSnap = await get(clubRef("directorio"));
      if (dirSnap.exists()) {
        const dir = dirSnap.val();
        const players = dir.players || [];
        const idx = players.findIndex(p => p.id === jugador.id);
        if (idx >= 0) {
          players[idx] = { ...players[idx], nipHash: hashNuevo };
          await set(clubRef("directorio"), { ...dir, players });
          await set(ref(db, "directorio"), { ...dir, players }).catch(()=>{});
          if (onJugadorActualizado) onJugadorActualizado({ ...jugador, nipHash: hashNuevo });
        }
      }
      setNipMsg({ ok:true, texto:"✅ NIP actualizado correctamente." });
      setNipActual(""); setNipNuevo(""); setNipConfirm("");
      setTimeout(() => { setShowCambiarNip(false); setNipMsg(null); }, 2000);
    } catch(e) { setNipMsg({ ok:false, texto:"Error al actualizar NIP." }); }
    setNipLoading(false);
  };

  // Calcular edad a partir de fechaNac
  const calcEdad = (fn) => {
    if (!fn) return null;
    const hoy = new Date(); const nac = new Date(fn + "T12:00:00");
    let edad = hoy.getFullYear() - nac.getFullYear();
    if (hoy.getMonth() < nac.getMonth() || (hoy.getMonth()===nac.getMonth() && hoy.getDate()<nac.getDate())) edad--;
    return edad;
  };
  const edad = calcEdad(jugador.fechaNac);

  return (
    <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
      <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"16px", display:"flex", flexDirection:"column", gap:10 }}>
        {/* Correo con badge de recuperación */}
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", paddingBottom:8, borderBottom:`1px solid ${D.border}44` }}>
          <span style={{ fontSize:13, color:D.textSub }}>Nombre</span>
          <span style={{ fontSize:13, color:D.text, fontWeight:600 }}>{jugador.name}</span>
        </div>
        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", paddingBottom:8, borderBottom:`1px solid ${D.border}44`, gap:8 }}>
          <span style={{ fontSize:13, color:D.textSub }}>Correo</span>
          <div style={{ display:"flex", alignItems:"center", gap:6 }}>
            <span style={{ fontSize:13, color:jugador.email ? D.text : D.textSub, fontWeight:600 }}>{jugador.email||"—"}</span>
            {jugador.email
              ? <span style={{ fontSize:10, background:"#1a4a1a", color:"#4CAF50", borderRadius:6, padding:"2px 6px", fontWeight:700 }}>🔒 Recuperación activa</span>
              : <span style={{ fontSize:10, background:`${D.gold}22`, color:D.gold, borderRadius:6, padding:"2px 6px", fontWeight:700 }}>Sin correo</span>
            }
          </div>
        </div>
        {[
          ["Teléfono", jugador.tel||"—"],
          ["Fecha nac.", jugador.fechaNac ? `${jugador.fechaNac}${edad!=null?" ("+edad+" años)":""}` : "—"],
          ["ID Jugador", fmtPlayerId(jugador.id)],
          ["HC (Ventajas)", jugador.hc],
          ["WHS HI", whsEstablecido && whsHI != null ? whsHI.toFixed(1)+" ✓" : `${whsHoyos}/54 hoyos`],
        ].map(([k,v]) => (
          <div key={k} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", paddingBottom:8, borderBottom:`1px solid ${D.border}44` }}>
            <span style={{ fontSize:13, color:D.textSub }}>{k}</span>
            <span style={{ fontSize:13, color:D.text, fontWeight:600 }}>{v}</span>
          </div>
        ))}
        {/* Fila RIC */}
        {ricData && (
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", paddingBottom:8, borderBottom:`1px solid ${D.border}44` }}>
            <span style={{ fontSize:13, color:D.textSub }}>RIC</span>
            <div style={{ display:"flex", alignItems:"center", gap:8 }}>
              <span style={{ fontSize:16, fontWeight:800, color:D.gold }}>{ricData.ric}</span>
              <span style={{ fontSize:10, color: ricData.confiabilidad==="alta"?"#4CAF50":ricData.confiabilidad==="media"?D.gold:D.textSub, background:"rgba(255,255,255,0.05)", borderRadius:6, padding:"2px 7px", fontWeight:700 }}>
                {ricData.confiabilidad==="alta"?"Alta":ricData.confiabilidad==="media"?"Media":"Baja"}
                {!ricData.whcValido && " · Provisional"}
              </span>
            </div>
          </div>
        )}
        {!jugador.email && (
          <div style={{ fontSize:11, color:D.gold, padding:"6px 0 2px", lineHeight:1.5 }}>
            💡 Agrega tu correo en "Editar mis datos" para poder recuperar tu NIP sin depender del administrador.
          </div>
        )}
      </div>

      <button onClick={onEditarPerfil}
        style={{ padding:"12px", border:`1px solid ${D.gold}55`, borderRadius:12, background:`${D.gold}11`, color:D.gold, fontSize:14, fontWeight:600, cursor:"pointer" }}>
        ✏️ Editar mis datos
      </button>

      {/* Cambiar NIP */}
      <button onClick={() => { setShowCambiarNip(!showCambiarNip); setNipMsg(null); setNipActual(""); setNipNuevo(""); setNipConfirm(""); }}
        style={{ padding:"12px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:14, fontWeight:600, cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"center", gap:8 }}>
        🔑 {showCambiarNip ? "Cancelar cambio de NIP" : "Cambiar NIP"}
      </button>

      {showCambiarNip && (
        <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"16px", display:"flex", flexDirection:"column", gap:12 }}>
          <div style={{ fontSize:12, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>Cambiar contraseña (NIP)</div>

          {[
            ["NIP actual", nipActual, setNipActual, "nip-actual"],
            ["NIP nuevo (mín. 4 dígitos)", nipNuevo, setNipNuevo, "nip-nuevo"],
            ["Confirmar NIP nuevo", nipConfirm, setNipConfirm, "nip-confirm"],
          ].map(([label, val, setter, id]) => (
            <div key={id}>
              <div style={{ fontSize:11, color:D.textSub, marginBottom:4 }}>{label}</div>
              <input
                id={id} type="password" inputMode="numeric" maxLength={6}
                value={val}
                onChange={e => { setter(e.target.value.replace(/\D/g,"")); setNipMsg(null); }}
                placeholder="••••"
                style={{ width:"100%", padding:"12px 14px", fontSize:24, textAlign:"center", letterSpacing:8, fontWeight:900, border:`1px solid ${D.border}`, borderRadius:10, background:`${D.bg}`, color:D.text, boxSizing:"border-box", outline:"none" }}
              />
            </div>
          ))}

          {nipMsg && (
            <div style={{ fontSize:13, color: nipMsg.ok ? D.success||"#4CAF50" : D.danger, fontWeight:600, textAlign:"center" }}>
              {nipMsg.texto}
            </div>
          )}

          <button
            onClick={handleCambiarNip}
            disabled={nipLoading || !nipActual || nipNuevo.length < 4 || nipNuevo !== nipConfirm}
            style={{
              padding:"13px", border:"none", borderRadius:12, fontSize:14, fontWeight:700, cursor:"pointer",
              background: (!nipActual || nipNuevo.length < 4 || nipNuevo !== nipConfirm) ? D.surface : `linear-gradient(135deg,${D.gold},#B8860B)`,
              color: (!nipActual || nipNuevo.length < 4 || nipNuevo !== nipConfirm) ? D.textSub : "#000",
            }}>
            {nipLoading ? "Guardando…" : "Guardar nuevo NIP"}
          </button>
        </div>
      )}
    </div>
  );
}

// ─── JUGADOR HOME SCREEN ──────────────────────────────────────────────────────
function JugadorHomeScreen({ jugador: jugadorInicial, appStyle, onExit, onCrearTorneo, onIniciarRonda, onSalidaGrupal, onEntrarCodigo, onVerTorneo, onVerCodigos }) {
  const [jugador, setJugador]   = React.useState(jugadorInicial);
  const [historial, setHistorial] = React.useState([]);
  const [todasRondas, setTodasRondas] = React.useState([]);
  const [loading, setLoading]   = React.useState(true);
  const [tab, setTab]           = React.useState("resumen");
  const [editandoPerfil, setEditandoPerfil] = React.useState(false);
  const [notifBadge, setNotifBadge] = React.useState(0);
  // Torneo activo creado por este jugador
  const [torneoJugador, setTorneoJugador] = React.useState(() => {
    try { return JSON.parse(localStorage.getItem("h19-jugador-torneo")||"null"); } catch(e) { return null; }
  });

  const [todasTorneos, setTodasTorneos] = React.useState([]);
  const [ricData, setRicData] = React.useState(null); // { ric, hiNorm, whcNorm, scoreNorm, domNorm, whcValido, confiabilidad, nRondas, nTorneos }

  const cargarHistorial = React.useCallback(() => {
    setLoading(true);
    Promise.all([get(clubRef("historial")), get(clubRef("torneos")), get(clubRef("directorio"))]).then(([snap, tornSnap, dirSnap]) => {
      const todas = snap.exists() ? Object.values(snap.val()) : [];
      const torneos = tornSnap.exists()
        ? Object.entries(tornSnap.val()).filter(([,v]) => v.status==="finalizado").map(([k,v]) => ({ ...v, id:k }))
        : [];
      const dirAll = dirSnap.exists() ? (dirSnap.val().players || []) : [];
      setTodasTorneos(torneos);
      setTodasRondas(todas);

      // Calcular RIC del jugador
      try {
        const crudo = calcRIC(jugador, todas, torneos, dirAll);
        const normalizado = normalizarRICs([crudo]);
        setRicData(normalizado[0] || null);
      } catch(e) { /* RIC no crítico */ }

      if (!snap.exists()) { setLoading(false); return; }
      const idNum = parseInt(String(jugador.id).replace(/\D/g,""), 10);
      const misRondas = todas
        .filter(r => {
          if (r.playerIds) {
            if (r.playerIds.some(id => {
              const n = parseInt(String(id).replace(/\D/g,""), 10);
              return String(id) === String(jugador.id) || n === idNum;
            })) return true;
          }
          if (r.playerNames && r.playerNames.includes(jugador.name)) return true;
          if (r.jugadores) {
            const arr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores);
            if (arr.some(j => j.nombre === jugador.name || j.name === jugador.name)) return true;
          }
          return false;
        })
        .sort((a,b) => (b.fechaTs||0) - (a.fechaTs||0));
      setHistorial(misRondas);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, [jugador.id, jugador.name]);

  React.useEffect(() => { cargarHistorial(); }, [cargarHistorial]);

  // onIniciarRonda navega a jugador-ronda (pantalla independiente)

  // Cargar badge de notificaciones pendientes al montar
  React.useEffect(() => {
    get(clubRef(`notificaciones/${jugador.id}`)).then(snap => {
      if (!snap.exists()) return;
      const count = Object.values(snap.val()).filter(n => n.estado==="pendiente").length;
      setNotifBadge(count);
    }).catch(()=>{});
  }, [jugador.id]);

  const totalRondas = historial.length;

  // Helper: obtiene el bruto de un jugador en una ronda usando cascada de fuentes
  const getBrutoEnRonda = (r, jugId, jugNombre) => {
    const pi = _playerIndex(r, jugId, jugNombre);
    if (pi < 0) return null;
    const jugsArr = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores||{});
    const brutoDeJug = jugsArr[pi]?.bruto ?? null;
    const brutoDeHoyo = r.scoresPorHoyo?.[pi]
      ? r.scoresPorHoyo[pi].reduce((a,b) => a + (b||0), 0) || null
      : null;
    const brutoDeTotal = r.totalScores?.[pi] ?? null;
    return brutoDeJug ?? brutoDeHoyo ?? brutoDeTotal;
  };

  const mejorScore = historial.length > 0
    ? (() => {
        const vals = historial.map(r => getBrutoEnRonda(r, jugador.id, jugador.name)).filter(s => s != null && s > 0);
        return vals.length > 0 ? Math.min(...vals) : null;
      })()
    : null;
  const avgScore = historial.length > 0 ? (() => {
    const scores = historial.map(r => getBrutoEnRonda(r, jugador.id, jugador.name)).filter(s => s !== null && s > 0);
    return scores.length > 0 ? (scores.reduce((a,b)=>a+b,0)/scores.length).toFixed(1) : null;
  })() : null;

  // Calcular WHS Handicap Index del jugador usando el motor WHS existente
  const whsResumen = React.useMemo(() => {
    if (todasRondas.length === 0) return null;
    try { return whs_resumenJugador(jugador.name, todasRondas, jugador.id); } catch(e) { return null; }
  }, [todasRondas, jugador.name, jugador.id]);
  const whsHI = whsResumen?.hiEstablecido ? whsResumen.currentHI : null;
  const whsHoyos = whsResumen?.totalHoyosAcumulados || 0;
  const whsEstablecido = whsResumen?.hiEstablecido || false;

  const TABS = [
    ["resumen","📊","Resumen"],
    ["estadisticas","📈","Estadísticas"],
    ["perfil","👤","Perfil"],
    ["grupos","🤝","Grupos"],
    ["notifs","🔔","Notifs"],
  ];

  return (
    <div style={{ ...appStyle, display:"flex", flexDirection:"column", minHeight:"100vh" }}>
      {/* Header */}
      <div style={{ background:`linear-gradient(135deg,#1A1200,#2A1E00)`, padding:"20px 16px 14px", borderBottom:`1px solid ${D.gold}33` }}>
        <div style={{ display:"flex", alignItems:"center", gap:12 }}>
          <Avatar name={jugador.name} id={jugador.id} size={44} />
          <div style={{ flex:1 }}>
            <div style={{ fontSize:18, fontWeight:800, color:D.gold }}>{jugador.name}</div>
            <div style={{ fontSize:12, color:D.textSub }}>
              HC {jugador.hc}
              {whsEstablecido && whsHI != null && <span style={{ color:"#4CAF50", marginLeft:6 }}>· WHS {whsHI.toFixed(1)}</span>}
              {ricData && <span style={{ color:D.gold, marginLeft:6 }}>· RIC {ricData.ric}</span>}
              {" · "}{fmtPlayerId(jugador.id)} · Chacales Team
            </div>
          </div>
          <button onClick={onExit} style={{ padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>Salir</button>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display:"flex", borderBottom:`1px solid ${D.border}`, overflowX:"auto" }}>
        {TABS.map(([t,icon,label]) => (
          <button key={t} onClick={() => { setTab(t); setEditandoPerfil(false); }}
            style={{ flex:"1 0 auto", padding:"10px 6px", border:"none", borderBottom:`2px solid ${tab===t?D.gold:"transparent"}`, background:"transparent", color:tab===t?D.gold:D.textSub, fontSize:11, fontWeight:tab===t?700:400, cursor:"pointer", position:"relative", whiteSpace:"nowrap" }}>
            {icon}{t==="notifs" && notifBadge>0 && (
              <span style={{ position:"absolute", top:6, right:4, background:"#e74c3c", color:"#fff", fontSize:9, borderRadius:"50%", width:14, height:14, display:"flex", alignItems:"center", justifyContent:"center", fontWeight:700 }}>{notifBadge}</span>
            )}
            <br/><span style={{ fontSize:10 }}>{label}</span>
          </button>
        ))}
      </div>

      <div style={{ flex:1, padding:"16px", overflow:"auto" }}>
        {/* RESUMEN */}
        {tab === "resumen" && (
          loading ? <div style={{ textAlign:"center", color:D.textSub, padding:32 }}>Cargando…</div> : (
          <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
            <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:10 }}>
              {[["Rondas",totalRondas,"⛳"],["HC",jugador.hc,"🏌️"],["Mejor",mejorScore??"-","🏆"]].map(([label,val,icon]) => (
                <div key={label} style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"14px 8px", textAlign:"center" }}>
                  <div style={{ fontSize:20 }}>{icon}</div>
                  <div style={{ fontSize:20, fontWeight:800, color:D.gold, marginTop:4 }}>{val}</div>
                  <div style={{ fontSize:10, color:D.textSub, marginTop:2 }}>{label}</div>
                </div>
              ))}
            </div>
            {/* WHS Handicap Index */}
            <div style={{ background:"#0D1F0D", border:"1px solid #4CAF5044", borderRadius:12, padding:"12px 16px" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
                <div style={{ fontSize:12, fontWeight:700, color:"#4CAF50" }}>🌍 WHS Handicap Index</div>
                <div style={{ fontSize:10, color:D.textSub }}>{whsHoyos}/54 hoyos acumulados</div>
              </div>
              {whsEstablecido && whsHI != null ? (
                <div style={{ display:"flex", alignItems:"baseline", gap:8 }}>
                  <div style={{ fontSize:28, fontWeight:900, color:"#4CAF50" }}>{whsHI.toFixed(1)}</div>
                  {whsResumen?.lowHI != null && whsResumen.lowHI < whsHI && (
                    <div style={{ fontSize:11, color:D.textSub }}>Low HI: {whsResumen.lowHI.toFixed(1)}</div>
                  )}
                </div>
              ) : (
                <div style={{ fontSize:12, color:D.textSub }}>
                  {whsHoyos < 54
                    ? `Se necesitan 54 hoyos para establecer HI. Llevas ${whsHoyos} hoyos válidos.`
                    : "Calculando…"}
                </div>
              )}
            </div>
            {ricData && (() => {
              const confColor = ricData.confiabilidad === "alta" ? "#4CAF50" : ricData.confiabilidad === "media" ? D.gold : D.textSub;
              const confLabel = ricData.confiabilidad === "alta" ? "Alta" : ricData.confiabilidad === "media" ? "Media" : "Baja";
              const pesos = ricData.pesos || {};
              return (
                <div style={{ background:"#1A1500", border:`2px solid ${D.gold}55`, borderRadius:12, padding:"14px 16px" }}>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
                    <div>
                      <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>🎯 Rating RIC</div>
                      <div style={{ fontSize:10, color:D.textSub, marginTop:2 }}>Rating Integral de Competitividad</div>
                    </div>
                    <div style={{ textAlign:"right" }}>
                      <div style={{ fontSize:32, fontWeight:900, color:D.gold }}>{ricData.ric}</div>
                      <div style={{ fontSize:10, color:confColor, fontWeight:700 }}>
                        Confiabilidad {confLabel}
                        {!ricData.whcValido && " · Provisional"}
                      </div>
                    </div>
                  </div>
                  <div style={{ display:"grid", gridTemplateColumns:"repeat(4,1fr)", gap:6 }}>
                    {[
                      { key:"hi",    label:"HC",    val:ricData.hiNorm,    pct: Math.round((pesos.hi||0)*100) },
                      { key:"whc",   label:"WHC",   val:ricData.whcNorm,   pct: Math.round((pesos.whc||0)*100) },
                      { key:"score", label:"Score", val:ricData.scoreNorm, pct: Math.round((pesos.score||0)*100) },
                      { key:"dom",   label:"Dom.",  val:ricData.domNorm,   pct: Math.round((pesos.dom||0)*100) },
                    ].map(({ key, label, val, pct }) => (
                      <div key={key} style={{ background:"rgba(255,255,255,0.05)", borderRadius:8, padding:"8px 6px", textAlign:"center" }}>
                        <div style={{ fontSize:9, color:D.textSub, textTransform:"uppercase", letterSpacing:0.5 }}>{label}</div>
                        <div style={{ fontSize:17, fontWeight:900, color: val != null ? D.text : D.textSub, marginTop:3 }}>
                          {val != null ? val : "—"}
                        </div>
                        <div style={{ fontSize:8, color:D.textSub, marginTop:1 }}>{pct}%</div>
                      </div>
                    ))}
                  </div>
                  {!ricData.whcValido && (
                    <div style={{ marginTop:8, fontSize:10, color:D.textSub, padding:"6px 10px", background:"rgba(255,255,255,0.03)", borderRadius:8 }}>
                      ⚠️ Sin WHC válido — pesos redistribuidos. Se incorporará al completar 54 hoyos.
                    </div>
                  )}
                </div>
              );
            })()}
            {avgScore && (
              <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"12px 16px", display:"flex", justifyContent:"space-between", alignItems:"center" }}>
                <div style={{ fontSize:13, color:D.textSub }}>Score promedio</div>
                <div style={{ fontSize:18, fontWeight:700, color:D.text }}>{avgScore}</div>
              </div>
            )}
            {totalRondas === 0 && <div style={{ textAlign:"center", color:D.textSub, padding:"8px 0 0", fontSize:13 }}>Aún no hay rondas registradas.</div>}

            {/* ── Banner torneo activo (si creó uno) ── */}
            {torneoJugador && (
              <div style={{ background:"#E8F5E9", border:`1px solid #4CAF50`, borderRadius:12, padding:"12px 14px" }}>
                <div style={{ fontSize:12, fontWeight:700, color:"#2E7D32", marginBottom:8 }}>🏆 Torneo activo: {torneoJugador.nombre}</div>
                <div style={{ display:"flex", gap:6 }}>
                  <button onClick={() => onVerTorneo?.()}
                    style={{ flex:1, padding:"9px 8px", border:"none", borderRadius:8, background:"#4CAF50", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    👁️ Ver torneo
                  </button>
                  <button onClick={() => onVerCodigos?.()}
                    style={{ flex:1, padding:"9px 8px", border:`1px solid #4CAF50`, borderRadius:8, background:"transparent", color:"#2E7D32", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                    🔑 Ver códigos
                  </button>
                  <button onClick={() => { try{localStorage.removeItem("h19-jugador-torneo");}catch(e){} setTorneoJugador(null); }}
                    style={{ padding:"9px 10px", border:`1px solid #ccc`, borderRadius:8, background:"transparent", color:"#999", fontSize:12, cursor:"pointer" }}>
                    ✕
                  </button>
                </div>
              </div>
            )}

            {/* ── 3 Tipos de salida + Entrar con código ── */}
            <div style={{ marginTop:4 }}>
              <div style={{ fontSize:11, color:D.textSub, fontWeight:700, textTransform:"uppercase", letterSpacing:1, marginBottom:10 }}>⛳ Selecciona tu tipo de salida</div>
              <div style={{ display:"flex", flexDirection:"column", gap:10 }}>

                {/* 1 — Ronda Individual */}
                <button onClick={() => onIniciarRonda?.()}
                  style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid ${D.gold}55`, borderRadius:16, background:`linear-gradient(135deg,${D.gold}18,${D.gold}08)`, cursor:"pointer", textAlign:"left", width:"100%", boxSizing:"border-box" }}>
                  <div style={{ fontSize:32, lineHeight:1 }}>⛳</div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:16, fontWeight:800, color:D.gold }}>Ronda Individual</div>
                    <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Cualquier hoyo · Solo historial y WHS</div>
                  </div>
                  <div style={{ fontSize:18, color:D.gold, opacity:0.6 }}>›</div>
                </button>

                {/* 2 — Única Salida Grupal */}
                <button onClick={() => onSalidaGrupal?.()}
                  style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #4FC3F755`, borderRadius:16, background:`linear-gradient(135deg,#4FC3F718,#4FC3F708)`, cursor:"pointer", textAlign:"left", width:"100%", boxSizing:"border-box" }}>
                  <div style={{ fontSize:32, lineHeight:1 }}>🤝</div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:16, fontWeight:800, color:"#4FC3F7" }}>Única Salida Grupal</div>
                    <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Un grupo · Cualquier hoyo · Con o sin apuestas</div>
                  </div>
                  <div style={{ fontSize:18, color:"#4FC3F7", opacity:0.6 }}>›</div>
                </button>

                {/* 3 — Crear Torneo */}
                <button onClick={onCrearTorneo}
                  style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #4CAF5055`, borderRadius:16, background:`linear-gradient(135deg,#4CAF5018,#4CAF5008)`, cursor:"pointer", textAlign:"left", width:"100%", boxSizing:"border-box" }}>
                  <div style={{ fontSize:32, lineHeight:1 }}>🏆</div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:16, fontWeight:800, color:"#4CAF50" }}>Crear Torneo</div>
                    <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>2+ grupos · Salidas múltiples · Con o sin apuestas</div>
                  </div>
                  <div style={{ fontSize:18, color:"#4CAF50", opacity:0.6 }}>›</div>
                </button>

                {/* 4 — Entrar con código de grupo */}
                <button onClick={() => onEntrarCodigo?.()}
                  style={{ display:"flex", alignItems:"center", gap:14, padding:"16px 18px", border:`2px solid #AB47BC55`, borderRadius:16, background:`linear-gradient(135deg,#AB47BC18,#AB47BC08)`, cursor:"pointer", textAlign:"left", width:"100%", boxSizing:"border-box" }}>
                  <div style={{ fontSize:32, lineHeight:1 }}>🔗</div>
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:16, fontWeight:800, color:"#AB47BC" }}>Entrar con código</div>
                    <div style={{ fontSize:12, color:D.textSub, marginTop:3 }}>Úsate al torneo que creó el organizador</div>
                  </div>
                  <div style={{ fontSize:18, color:"#AB47BC", opacity:0.6 }}>›</div>
                </button>

              </div>
            </div>
          </div>
          )
        )}

        {/* RONDAS */}
        {tab === "estadisticas" && (
          <EstadisticasJugadorPanel jugador={jugador} todasRondas={todasRondas} loading={loading} ricData={ricData} />
        )}

        {/* PERFIL */}
        {tab === "perfil" && (
          editandoPerfil ? (
            <JugadorPerfilEditor jugador={jugador}
              onSaved={(jActualizado) => { setJugador(jActualizado); setEditandoPerfil(false); }}
              onCancel={() => setEditandoPerfil(false)} />
          ) : (
            <JugadorPerfilTab jugador={jugador} onEditarPerfil={() => setEditandoPerfil(true)} whsEstablecido={whsEstablecido} whsHI={whsHI} whsHoyos={whsHoyos} onJugadorActualizado={j => setJugador(j)} ricData={ricData} />
          )
        )}

        {/* GRUPOS */}
        {tab === "grupos" && (
          <div style={{ display:"flex", flexDirection:"column", gap:12 }}>
            {/* Botón crear torneo */}
            <button onClick={onCrearTorneo}
              style={{ padding:"14px 16px", border:`1px solid ${D.gold}55`, borderRadius:14, background:`linear-gradient(135deg,#1A3A1A,#2E5C2E)`, color:D.gold, fontSize:15, fontWeight:800, cursor:"pointer", display:"flex", alignItems:"center", gap:10, width:"100%", boxSizing:"border-box" }}>
              <span style={{ fontSize:22 }}>🏆</span>
              <div style={{ textAlign:"left" }}>
                <div>Crear torneo (salida múltiple)</div>
                <div style={{ fontSize:11, color:D.textSub, fontWeight:400, marginTop:2 }}>Organiza grupos, define apuestas y comparte códigos</div>
              </div>
            </button>
            <GruposPanel jugador={jugador} />
          </div>
        )}

        {/* NOTIFICACIONES */}
        {tab === "notifs" && (
          <NotificacionesPanel jugador={jugador}
            onBadgeChange={count => setNotifBadge(count)} />
        )}
      </div>
    </div>
  );
}

// ─── ADMIN APP ────────────────────────────────────
// ─── ESTADÍSTICAS DE JUGADORES ────────────────────────────────

// ════════════════════════════════════════════════════════════════
// HANDICAP ENGINE — FASE 1 — World Handicap System (WHS)
// Solo lectura. No modifica el HC actual de la app.
// CR=54.9, Slope=106 para Club de Golf La Huerta (9 hoyos)
// Stroke Index: PENDIENTE — no se inventan valores
// ════════════════════════════════════════════════════════════════

const WHS_CAMPO_CONFIG = {
  huerta: {
    courseRating18: 54.9,   // CR oficial para 18 hoyos (campo de 9 jugado 2 veces)
    courseRating9:  27.45,  // CR para 9 hoyos reales = 54.9 / 2
    slopeRating9:   106,    // Slope (mismo para 9h y 18h)
    par9:           29,     // Par total 9 hoyos
    par18:          58,     // Par total 18 hoyos
    nHoles:         9,
    // Stroke Index oficial (18 hoyos). Fuente: configuracion oficial proporcionada.
    strokeIndex: [4,16,6,18,12,2,10,14,8,3,15,5,17,11,1,9,13,7],
    // Hoyo:         1  2  3   4  5  6   7   8  9 10  11 12  13  14 15 16  17 18
    pares: [4,3,3,3,3,4,3,3,3], // 9 hoyos — se repiten para 18
  },
};

// Tabla oficial WHS — Rules of Handicapping 2024, Section 5.2
const WHS_TABLE = [
  { min:3,  max:3,  use:1, adj:-2.0 },
  { min:4,  max:4,  use:1, adj:-1.0 },
  { min:5,  max:5,  use:1, adj:0.0  },
  { min:6,  max:6,  use:2, adj:-1.0 },
  { min:7,  max:8,  use:2, adj:0.0  },
  { min:9,  max:11, use:3, adj:0.0  },
  { min:12, max:14, use:4, adj:0.0  },
  { min:15, max:16, use:5, adj:0.0  },
  { min:17, max:18, use:6, adj:0.0  },
  { min:19, max:19, use:7, adj:0.0  },
  { min:20, max:20, use:8, adj:0.0  },
];

function whs_calcScoreDifferential9({ adjustedScore, courseRating, slopeRating, pcc = 0 }) {
  if (adjustedScore == null || courseRating == null || slopeRating == null) return null;
  return Math.round(((113 / slopeRating) * (adjustedScore - courseRating - pcc)) * 10) / 10;
}

function whs_calcExpectedDiff9({ handicapIndex, courseRating, slopeRating, par }) {
  if (handicapIndex == null || courseRating == null || slopeRating == null || par == null) return null;
  return Math.round(((handicapIndex / 2) * (slopeRating / 113) + (courseRating - par)) * 10) / 10;
}

function whs_combine9HoleDiffs(diff9, expectedDiff9) {
  if (diff9 == null || expectedDiff9 == null) return null;
  return Math.round((diff9 + expectedDiff9) * 10) / 10;
}

function whs_applyCapProcedure(calculatedHI, lowHI) {
  if (calculatedHI == null) return { hi: null, softCapApplied: false, hardCapApplied: false };
  if (lowHI == null) return { hi: Math.min(54.0, Math.round(calculatedHI * 10) / 10), softCapApplied: false, hardCapApplied: false };
  let hi = calculatedHI;
  let softCapApplied = false;
  let hardCapApplied = false;
  if (hi > lowHI + 3.0) { softCapApplied = true; hi = lowHI + 3.0 + (hi - lowHI - 3.0) * 0.5; }
  if (hi > lowHI + 5.0) { hardCapApplied = true; hi = lowHI + 5.0; }
  return { hi: Math.min(54.0, Math.round(hi * 10) / 10), softCapApplied, hardCapApplied };
}

function whs_applyESR(scoreDiff, handicapIndex) {
  if (scoreDiff == null || handicapIndex == null) return 0;
  const delta = handicapIndex - scoreDiff;
  if (delta >= 10.0) return -2.0;
  if (delta >= 7.0)  return -1.0;
  return 0;
}

function whs_calculateHandicapIndex(validDiffs) {
  const n = validDiffs.length;
  if (n < 3) return null;
  const row = WHS_TABLE.find(r => n >= r.min && n <= r.max);
  if (!row) return null;
  const sorted = [...validDiffs].sort((a, b) => a.diff18 - b.diff18);
  const best = sorted.slice(0, row.use);
  const avg = best.reduce((s, r) => s + r.diff18, 0) / best.length;
  return Math.min(54.0, Math.max(0, Math.round((avg + row.adj) * 10) / 10));
}

function whs_buildScoringRecord(rondas, campoKey) {
  const cfg = WHS_CAMPO_CONFIG[campoKey];
  if (!cfg) return { error: "Campo no configurado", records: [], currentHI: null, lowHI: null, hiEstablecido: false, totalHoyosAcumulados: 0 };
  const sorted = [...rondas].sort((a, b) => (a.fechaTs || 0) - (b.fechaTs || 0));
  const records = [];
  let currentHI = null;
  let lowHI = null;
  let totalHoyos = 0;
  let hiEstablecido = false;
  const siPendiente = cfg.strokeIndex === null;

  for (const ronda of sorted) {
    const adj = ronda.bruto;
    if (adj == null) continue;
    totalHoyos += (ronda.nHoles || 9);
    const diff9 = whs_calcScoreDifferential9({ adjustedScore: adj, courseRating: cfg.courseRating9, slopeRating: cfg.slopeRating9, pcc: ronda.pcc || 0 });
    const base = { fecha: ronda.fecha, fechaTs: ronda.fechaTs, campo: campoKey, nHoles: 9, scoreOriginal: ronda.bruto, scoreAjustado: adj, courseRating: cfg.courseRating9, slopeRating: cfg.slopeRating9, par: cfg.par9, pcc: ronda.pcc || null, diff9, strokeIndexPendiente: siPendiente };

    if (!hiEstablecido) {
      records.push({ ...base, expectedDiff9: null, diff18: null, scoreType: "9H-INICIAL", hiAntes: null, hiDespues: null, lowHI: null, esrReduction: 0, softCapApplied: false, hardCapApplied: false, nota: totalHoyos < 54 ? "Acumulando: " + totalHoyos + "/54 hoyos" : "Estableciendo HI inicial" });
      if (totalHoyos >= 54) {
        // Emparejar records para obtener diferenciales de 18h
        const diffs = [];
        for (let i = 0; i + 1 < records.length; i += 2) {
          if (records[i].diff9 != null && records[i+1].diff9 != null) {
            diffs.push({ diff18: Math.round((records[i].diff9 + records[i+1].diff9) * 10) / 10 });
          }
        }
        if (records.length % 2 === 1 && records[records.length-1].diff9 != null) {
          diffs.push({ diff18: Math.round(records[records.length-1].diff9 * 2 * 10) / 10 });
        }
        currentHI = whs_calculateHandicapIndex(diffs);
        lowHI = currentHI;
        hiEstablecido = true;
        records[records.length - 1].hiDespues = currentHI;
        records[records.length - 1].lowHI = lowHI;
        records[records.length - 1].nota = "HI inicial establecido";
      }
      continue;
    }

    const expectedDiff9 = whs_calcExpectedDiff9({ handicapIndex: currentHI, courseRating: cfg.courseRating9, slopeRating: cfg.slopeRating9, par: cfg.par9 });
    const diff18 = whs_combine9HoleDiffs(diff9, expectedDiff9);
    const esrReduction = whs_applyESR(diff18, currentHI);
    const validDiffs = [...records.filter(r => r.diff18 != null).map(r => ({ diff18: r.diff18 })), { diff18: diff18 + esrReduction }];
    const rawHI = whs_calculateHandicapIndex(validDiffs.slice(-20));
    if (rawHI != null && (lowHI == null || rawHI < lowHI)) lowHI = rawHI;
    const { hi: hiDespues, softCapApplied, hardCapApplied } = whs_applyCapProcedure(rawHI, lowHI);
    const hiAntes = currentHI;
    currentHI = hiDespues;
    records.push({ ...base, expectedDiff9, diff18, scoreType: "N", hiAntes, hiDespues, lowHI, esrReduction, softCapApplied, hardCapApplied, nota: siPendiente ? "Score ajustado = bruto (Stroke Index pendiente)" : null });
  }
  return { records, currentHI, lowHI, hiEstablecido, totalHoyosAcumulados: totalHoyos };
}

// ─── PANTALLA WHS ────────────────────────────────

// ════════════════════════════════════════════════════════════════
// HANDICAP ENGINE — FASE 2A — World Handicap System (WHS)
// Mejoras sin requerir Stroke Index
// ════════════════════════════════════════════════════════════════

/**
 * Validaciones WHS para aceptar un score de 9 hoyos
 * Fuente: Rules of Handicapping 2024, Section 2.1
 * Devuelve { elegible: bool, motivos: string[] }
 */
function whs_validarScore(ronda, campoKey) {
  const cfg = WHS_CAMPO_CONFIG[campoKey];
  const motivos = [];

  if (!ronda.fecha && !ronda.fechaTs) motivos.push("Fecha no disponible");
  if (!ronda.bruto && ronda.bruto !== 0) motivos.push("Score bruto no disponible");
  if (ronda.bruto != null && ronda.bruto < 1) motivos.push("Score bruto invalido (menor a 1)");
  if (!campoKey || !cfg) motivos.push("Campo no configurado en WHS");
  if (cfg && !cfg.courseRating9) motivos.push("Course Rating no disponible");
  if (cfg && !cfg.slopeRating9) motivos.push("Slope Rating no disponible");
  if (cfg && cfg.strokeIndex === null) motivos.push("Stroke Index pendiente — Net Double Bogey no aplicable (score ajustado = bruto)");
  if (ronda.nHoles && ronda.nHoles !== 9) motivos.push("Ronda no es de 9 hoyos — campo configurado solo para 9 hoyos");
  if (ronda.bruto != null && cfg && ronda.bruto < cfg.par9) motivos.push("Score menor al par del campo — verificar");

  // Advertencias (no bloquean elegibilidad)
  const advertencias = motivos.filter(m => m.includes("Stroke Index") || m.includes("verificar"));
  const bloqueantes = motivos.filter(m => !m.includes("Stroke Index") && !m.includes("verificar"));

  return {
    elegible: bloqueantes.length === 0,
    motivos: bloqueantes,
    advertencias,
    scoreAjustado: ronda.bruto, // Fase 2A: sin SI, score ajustado = bruto
    scoreAjustadoCompleto: cfg?.strokeIndex !== null, // true cuando SI esté configurado
  };
}

/**
 * Proceso correcto para las primeras 54 hoyos (WHS 2024)
 * 
 * Las rondas de 9 hoyos en la fase inicial NO se emparejan arbitrariamente.
 * Se procesan individualmente: cada ronda genera un diff9.
 * Al llegar a 54 hoyos (6 rondas × 9h) se establece el HI inicial
 * usando los diferenciales disponibles según tabla WHS.
 * 
 * Fuente: Rules of Handicapping 2024, Section 5.2a
 */
function whs_buildScoringRecordV2(rondas, campoKey) {
  const cfg = WHS_CAMPO_CONFIG[campoKey];
  if (!cfg) return {
    error: "Campo no configurado",
    records: [], currentHI: null, lowHI: null,
    hiEstablecido: false, totalHoyosAcumulados: 0,
  };

  // Ordenar cronológicamente — MUY IMPORTANTE para WHS
  const sorted = [...rondas]
    .sort((a, b) => (a.fechaTs || 0) - (b.fechaTs || 0));

  const records = [];
  let currentHI = null;
  let lowHI = null;
  let totalHoyos = 0;
  let hiEstablecido = false;

  for (const ronda of sorted) {
    // Validar antes de procesar
    const validacion = whs_validarScore(ronda, campoKey);
    if (!validacion.elegible) {
      records.push({
        fecha: ronda.fecha, fechaTs: ronda.fechaTs,
        campo: campoKey, nHoles: ronda.nHoles || 9,
        scoreOriginal: ronda.bruto, scoreAjustado: null,
        courseRating: cfg.courseRating9, slopeRating: cfg.slopeRating9,
        par: cfg.par9, pcc: ronda.pcc || null,
        diff9: null, expectedDiff9: null, diff18: null,
        scoreType: "INVALIDO",
        hiAntes: currentHI, hiDespues: null, lowHI,
        esrReduction: 0, softCapApplied: false, hardCapApplied: false,
        strokeIndexPendiente: cfg.strokeIndex === null,
        elegible: false,
        motivos: validacion.motivos,
        advertencias: validacion.advertencias,
        nota: "Score no elegible: " + validacion.motivos.join(", "),
      });
      continue;
    }

    // Aplicar NDB si tenemos scores por hoyo y HI establecido
    let adj = validacion.scoreAjustado;
    let detalleHoyos = null;
    let ch9 = null;
    let scoreNetoTotal = null;
    const siDisponible = cfg.strokeIndex !== null;

    if (siDisponible && ronda.scoresPorHoyo && currentHI != null) {
      // Fase 2B: aplicar Net Double Bogey
      const resultado = whs_procesarRonda9Hoyos(ronda.scoresPorHoyo, currentHI, campoKey);
      if (!resultado.error) {
        adj = resultado.scoreAjustadoTotal;
        detalleHoyos = resultado.detalleHoyos;
        ch9 = resultado.ch9;
        scoreNetoTotal = resultado.scoreNetoTotal;
      }
    }
    totalHoyos += (ronda.nHoles || 9);

    const diff9 = whs_calcScoreDifferential9({
      adjustedScore: adj,
      courseRating: cfg.courseRating9,
      slopeRating: cfg.slopeRating9,
      pcc: ronda.pcc || 0,
    });

    const baseRecord = {
      fecha: ronda.fecha, fechaTs: ronda.fechaTs,
      campo: campoKey, nHoles: 9,
      scoreOriginal: ronda.bruto, scoreAjustado: adj,
      courseRating: cfg.courseRating9, slopeRating: cfg.slopeRating9,
      par: cfg.par9, pcc: ronda.pcc || null,
      diff9,
      ch9, scoreNetoTotal, detalleHoyos,
      strokeIndexPendiente: cfg.strokeIndex === null,
      elegible: true,
      motivos: [],
      advertencias: validacion.advertencias,
    };

    if (!hiEstablecido) {
      // ── FASE INICIAL: acumular hasta 54 hoyos ──
      // Cada ronda se guarda con su diff9.
      // Cuando llegamos a 54 hoyos establecemos el HI.
      // NO emparejamos rondas arbitrariamente.
      // Usamos los diff9 disponibles según regla WHS de scores iniciales.

      const hoyosAntesDeEstaRonda = totalHoyos - (ronda.nHoles || 9);
      const nota = totalHoyos < 54
        ? "Fase inicial: " + totalHoyos + "/54 hoyos acumulados"
        : "Estableciendo HI inicial con " + records.filter(r=>r.diff9!=null).length + 1 + " diferenciales de 9h";

      records.push({
        ...baseRecord,
        expectedDiff9: null, diff18: null,
        scoreType: "9H-INICIAL",
        hiAntes: null, hiDespues: null, lowHI: null,
        esrReduction: 0, softCapApplied: false, hardCapApplied: false,
        nota,
      });

      if (totalHoyos >= 54) {
        // Establecer HI inicial
        // Regla WHS: para scores de 9h en fase inicial,
        // se usan pares de diferenciales de 9h para formar diferenciales de 18h.
        // Si el numero es impar, el ultimo se combina con el Expected basado
        // en el diff9 mas bajo disponible como aproximacion inicial.
        const validDiff9s = records
          .filter(r => r.diff9 != null && r.scoreType === "9H-INICIAL")
          .map(r => r.diff9);

        const diffs18 = [];
        for (let i = 0; i + 1 < validDiff9s.length; i += 2) {
          diffs18.push({ diff18: Math.round((validDiff9s[i] + validDiff9s[i+1]) * 10) / 10 });
        }
        // Si numero impar: el ultimo se combina consigo mismo (peor caso conservador)
        if (validDiff9s.length % 2 === 1) {
          const last = validDiff9s[validDiff9s.length - 1];
          diffs18.push({ diff18: Math.round(last * 2 * 10) / 10 });
        }

        currentHI = whs_calculateHandicapIndex(diffs18);
        lowHI = currentHI != null ? currentHI : null;
        // Solo marcar como establecido si se pudo calcular el HI
        hiEstablecido = currentHI != null;

        // Actualizar el ultimo record con el HI establecido
        const lastIdx = records.length - 1;
        records[lastIdx].hiDespues = currentHI;
        records[lastIdx].lowHI = lowHI;
        records[lastIdx].nota = currentHI != null
          ? "HI inicial establecido: " + currentHI.toFixed(1)
          : "54 hoyos acumulados pero no hay suficientes diferenciales validos aun";
      }
      continue;
    }

    // ── HI ESTABLECIDO: usar Expected Score ──
    // Si currentHI es null por alguna razón, tratar como inicial
    if (currentHI == null) {
      records.push({
        ...baseRecord,
        expectedDiff9: null, diff18: null,
        scoreType: "9H-SIN-HI",
        hiAntes: null, hiDespues: null, lowHI: null,
        esrReduction: 0, softCapApplied: false, hardCapApplied: false,
        nota: "HI no calculado aun — se necesitan mas rondas validas",
      });
      continue;
    }
    const expectedDiff9 = whs_calcExpectedDiff9({
      handicapIndex: currentHI,
      courseRating: cfg.courseRating9,
      slopeRating: cfg.slopeRating9,
      par: cfg.par9,
    });
    const diff18 = whs_combine9HoleDiffs(diff9, expectedDiff9);
    const esrReduction = whs_applyESR(diff18, currentHI);

    // Obtener los ultimos 20 diferenciales de 18h validos + el nuevo
    const prev20 = records
      .filter(r => r.diff18 != null)
      .slice(-20)
      .map(r => ({ diff18: r.diff18 }));
    const allDiffs = [...prev20, { diff18: (diff18 || 0) + esrReduction }];
    const rawHI = whs_calculateHandicapIndex(allDiffs.slice(-20));

    // Low HI: minimo en los ultimos 365 dias
    if (rawHI != null && (lowHI == null || rawHI < lowHI)) {
      lowHI = rawHI;
    }

    const { hi: hiDespues, softCapApplied, hardCapApplied } = whs_applyCapProcedure(rawHI, lowHI);
    const hiAntes = currentHI;
    // Solo actualizar currentHI si se calculó uno nuevo valido
    if (hiDespues != null) currentHI = hiDespues;

    let nota = null;
    if (esrReduction !== 0) nota = "ESR aplicado: " + esrReduction;
    if (softCapApplied) nota = (nota ? nota + " | " : "") + "Soft Cap aplicado";
    if (hardCapApplied) nota = (nota ? nota + " | " : "") + "Hard Cap aplicado";
    if (cfg.strokeIndex === null) nota = (nota ? nota + " | " : "") + "SI pendiente — score bruto";

    records.push({
      ...baseRecord,
      expectedDiff9, diff18,
      scoreType: "N",
      hiAntes, hiDespues, lowHI,
      esrReduction, softCapApplied, hardCapApplied,
      nota,
    });
  }

  return { records, currentHI, lowHI, hiEstablecido, totalHoyosAcumulados: totalHoyos };
}

/**
 * Devuelve el índice del jugador en una ronda, buscando primero por ID y con
 * fallback por nombre (compatibilidad con rondas guardadas antes de playerIds).
 */
function _playerIndex(ronda, jugadorId, jugadorNombre) {
  // Buscar por ID (rondas nuevas con playerIds)
  if (ronda.playerIds) {
    const idx = ronda.playerIds.findIndex(id => String(id) === String(jugadorId));
    if (idx >= 0) return idx;
  }
  // Fallback: buscar por nombre
  if (ronda.playerNames) {
    const idx = ronda.playerNames.indexOf(jugadorNombre);
    if (idx >= 0) return idx;
  }
  return -1;
}

/**
 * Resumen WHS de un jugador para mostrar en su perfil.
 * Acepta jugadorId (número o string) y jugadorNombre (para fallback en rondas antiguas).
 */
function whs_resumenJugador(jugadorNombre, rondas, jugadorId) {
  const mis = rondas
    .filter(r => {
      if (r.campo !== "huerta" && r.campo) return false;
      // Verificar participación: primero por ID, luego por nombre
      if (jugadorId != null && r.playerIds) {
        return r.playerIds.some(id => String(id) === String(jugadorId));
      }
      return (r.playerNames||[]).includes(jugadorNombre);
    })
    .map(r => {
      const pi = _playerIndex(r, jugadorId, jugadorNombre);
      if (pi < 0) return null;
      // Obtener score bruto por varias rutas
      const jugadores = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores||{});
      const brutoDeJugadores = jugadores[pi]?.bruto ?? null;
      const brutoDeScoresPorHoyo = r.scoresPorHoyo?.[pi]
        ? r.scoresPorHoyo[pi].reduce((a, b) => a + (b || 0), 0) || null
        : null;
      const brutoDeTotal = r.totalScores?.[pi] ?? null;
      const bruto = brutoDeJugadores ?? brutoDeScoresPorHoyo ?? brutoDeTotal;
      return { fecha: r.fecha, fechaTs: r.fechaTs || 0, nHoles: r.nHoles || 9, bruto, pcc: null };
    })
    .filter(r => r != null && r.bruto != null && r.bruto > 0);

  return whs_buildScoringRecordV2(mis, "huerta");
}



// ════════════════════════════════════════════════════════════════
// HANDICAP ENGINE — FASE 2B — Net Double Bogey + Score Ajustado
// Requiere Stroke Index configurado
// ════════════════════════════════════════════════════════════════

/**
 * Calcula el Course Handicap de un jugador para un campo/vuelta específica
 * Fórmula WHS: HI × (Slope / 113) + (CR - Par)
 * Fuente: Rules of Handicapping 2024, Section 6.1
 * Devuelve entero redondeado.
 */
function whs_calcCourseHandicap({ handicapIndex, slopeRating, courseRating, par }) {
  if (handicapIndex == null || slopeRating == null || courseRating == null || par == null) return null;
  const ch = handicapIndex * (slopeRating / 113) + (courseRating - par);
  return Math.round(ch);
}

/**
 * Calcula los golpes de handicap recibidos en cada hoyo.
 * Basado en Course Handicap y Stroke Index del hoyo.
 *
 * Regla:
 * - El jugador recibe 1 golpe en hoyos cuyo SI <= courseHandicap (si CH <= nHoles)
 * - Si CH > nHoles: recibe 1 golpe en todos + 1 adicional en hoyos con SI <= (CH - nHoles)
 * - Ejemplo CH=20, 18 hoyos: 1 en todos + 1 extra en SI 1 y 2
 *
 * Fuente: Rules of Handicapping 2024, Section 6.1
 *
 * @param {number} courseHandicap
 * @param {number[]} strokeIndexArray - SI de cada hoyo [SI_hoyo1, SI_hoyo2, ...]
 * @returns {number[]} golpesPorHoyo
 */
function whs_calcStrokesPerHole(courseHandicap, strokeIndexArray) {
  const nHoles = strokeIndexArray.length;
  return strokeIndexArray.map(si => {
    let golpes = 0;
    if (courseHandicap >= si) golpes += 1;
    // Golpes adicionales para CH > nHoles
    if (courseHandicap > nHoles) {
      const extra = courseHandicap - nHoles;
      if (extra >= si) golpes += 1;
    }
    // Golpes adicionales para CH > 2*nHoles (casos extremos)
    if (courseHandicap > nHoles * 2) {
      const extra2 = courseHandicap - nHoles * 2;
      if (extra2 >= si) golpes += 1;
    }
    return golpes;
  });
}

/**
 * Calcula el Net Double Bogey (NDB) por hoyo.
 * NDB = Par del hoyo + 2 + golpes de handicap recibidos en ese hoyo
 * Fuente: Rules of Handicapping 2024, Section 3.1
 *
 * @param {number} par - Par del hoyo
 * @param {number} strokesReceived - Golpes de handicap recibidos en ese hoyo
 * @returns {number} NDB score máximo para ese hoyo
 */
function whs_calcNDB(par, strokesReceived) {
  return par + 2 + strokesReceived;
}

/**
 * Ajusta el score de una ronda aplicando Net Double Bogey por hoyo.
 * Solo aplica cuando el jugador ya tiene HI establecido.
 *
 * @param {number[]} scoresOriginales - Score bruto por hoyo
 * @param {number[]} pares - Par por hoyo
 * @param {number[]} strokeIndexArray - SI por hoyo
 * @param {number} courseHandicap - CH del jugador
 * @returns {{ scoreAjustado: number, detalleHoyos: array }}
 */
function whs_ajustarScoreNDB(scoresOriginales, pares, strokeIndexArray, courseHandicap) {
  const golpesPorHoyo = whs_calcStrokesPerHole(courseHandicap, strokeIndexArray);
  const detalleHoyos = scoresOriginales.map((s, i) => {
    const par = pares[i];
    const golpes = golpesPorHoyo[i];
    const ndb = whs_calcNDB(par, golpes);
    const scoreOriginal = s;
    const scoreAjustado = Math.min(s, ndb); // NDB es el máximo
    const scoreNeto = s - golpes;
    return {
      hoyo: i + 1,
      par,
      strokeIndex: strokeIndexArray[i],
      scoreOriginal,
      golpesHC: golpes,
      ndb,
      scoreAjustado,
      scoreNeto,
      ndbAplicado: s > ndb,
    };
  });

  const scoreAjustadoTotal = detalleHoyos.reduce((a, h) => a + h.scoreAjustado, 0);
  const scoreNetoTotal = detalleHoyos.reduce((a, h) => a + h.scoreNeto, 0);

  return { scoreAjustadoTotal, scoreNetoTotal, detalleHoyos, golpesPorHoyo };
}

/**
 * Procesa una ronda de 9 hoyos con NDB y Expected Score (Fase 2B completa)
 * Para un campo de 9 hoyos: el SI de los hoyos 1-9 se usa directamente.
 * El Expected Score usa el CH para 9 hoyos (CH9 = CH18 / 2, redondeado).
 */
function whs_procesarRonda9Hoyos(scores9, handicapIndex, campoKey) {
  const cfg = WHS_CAMPO_CONFIG[campoKey];
  if (!cfg || !cfg.strokeIndex) return { error: "Campo o Stroke Index no configurado" };

  // Para 9 hoyos usamos los SI de los hoyos 1-9
  const si9 = cfg.strokeIndex.slice(0, 9);
  const pares9 = cfg.pares; // [4,3,3,3,3,4,3,3,3]

  // Course Handicap para 9 hoyos
  const ch18 = whs_calcCourseHandicap({
    handicapIndex,
    slopeRating: cfg.slopeRating9,
    courseRating: cfg.courseRating9,
    par: cfg.par9,
  });
  // CH para 9 hoyos = CH18 / 2 redondeado
  const ch9 = ch18 != null ? Math.round(ch18 / 2) : null;

  // Ajuste NDB
  const ajuste = whs_ajustarScoreNDB(scores9, pares9, si9, ch9 || 0);

  // Score Differential de 9 hoyos con score ajustado
  const diff9 = whs_calcScoreDifferential9({
    adjustedScore: ajuste.scoreAjustadoTotal,
    courseRating: cfg.courseRating9,
    slopeRating: cfg.slopeRating9,
    pcc: 0,
  });

  return {
    ch18, ch9,
    scoreAjustadoTotal: ajuste.scoreAjustadoTotal,
    scoreNetoTotal: ajuste.scoreNetoTotal,
    detalleHoyos: ajuste.detalleHoyos,
    diff9,
  };
}


function HandicapWHSScreen({ onExit, appStyle }) {
  const [jugadores, setJugadores] = useState([]);
  const [rondas, setRondas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [jugadorSel, setJugadorSel] = useState(null);
  const [detailIdx, setDetailIdx] = useState(null);
  const [whsResult, setWhsResult] = useState(null);
  const [tab, setTab] = useState("perfil"); // "perfil" | "grafica" | "comparativa"
  const [allResults, setAllResults] = useState({}); // nombre -> whsResult para comparativa
  const whsStatsRef = React.useRef(null);

  useEffect(() => {
    Promise.all([get(clubRef("historial")), get(clubRef("directorio"))]).then(([h, d]) => {
      const rondasData = h.exists() ? Object.values(h.val()) : [];
      setRondas(rondasData);
      const dirVal = d.exists() ? d.val() : null;
      const players = dirVal?.players ? (Array.isArray(dirVal.players) ? dirVal.players : Object.values(dirVal.players)) : [];
      setJugadores(players);
      // Calcular WHS para todos los jugadores (para comparativa)
      const allRes = {};
      players.forEach(p => {
        allRes[p.name] = whs_resumenJugador(p.name, rondasData, p.id);
      });
      setAllResults(allRes);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  const fmt1 = (n) => n != null ? n.toFixed(1) : "--";

  const seleccionar = (nombre) => {
    setJugadorSel(nombre); setDetailIdx(null);
    const mis = rondas
      .filter(r => (r.playerNames||[]).includes(nombre) && (r.campo === "huerta" || !r.campo))
      .map(r => {
        const pi = (r.playerNames||[]).indexOf(nombre);
        const jugs = Array.isArray(r.jugadores) ? r.jugadores : Object.values(r.jugadores||{});
        const bruto = jugs[pi]?.bruto ?? null;
        const sphs = r.scoresPorHoyo
          ? (Array.isArray(r.scoresPorHoyo) ? r.scoresPorHoyo : Object.values(r.scoresPorHoyo))
          : null;
        const sph = sphs ? sphs[pi] : null;
        return {
          fecha: r.fecha, fechaTs: r.fechaTs || 0,
          nHoles: r.nHoles || 9, bruto,
          scoresPorHoyo: Array.isArray(sph) ? sph.map(v => v ?? null) : null,
          pcc: null,
        };
      })
      .filter(r => r.bruto != null);
    setWhsResult(whs_buildScoringRecordV2(mis, "huerta"));
  };

  return (
    <div style={{ ...appStyle, overflowY:"auto" }}>
      <div style={{ background:"linear-gradient(135deg,#1A2A1A,#2E3D2E)", padding:"14px 16px", display:"flex", alignItems:"center", gap:10 }}>
        <button onClick={onExit} style={{ background:"none", border:"none", color:D.gold, fontSize:22, cursor:"pointer" }}>{"<"}</button>
        <div>
          <div style={{ fontSize:16, fontWeight:900, color:D.gold }}>WHS Handicap Engine</div>
          <div style={{ fontSize:11, color:D.textSub }}>Fases 1-4 · Solo consulta · No afecta HC actual</div>
        </div>
      </div>
      {/* Tabs */}
      <div style={{ display:"flex", borderBottom:`1px solid ${D.border}`, background:D.surface }}>
        {[["perfil","👤 Perfil"],["grafica","📈 Evolución"],["comparativa","🏆 Clasificación"]].map(([k,l]) => (
          <button key={k} onClick={() => setTab(k)}
            style={{ flex:1, padding:"10px 4px", border:"none", borderBottom:tab===k?`2px solid ${D.gold}`:"2px solid transparent", background:"transparent", color:tab===k?D.gold:D.textSub, fontSize:11, fontWeight:tab===k?700:400, cursor:"pointer" }}>
            {l}
          </button>
        ))}
      </div>
      <div style={{ padding:"12px 12px 80px" }}>
        <div style={{ background:"#1A2A1A", border:"1px solid #AA880044", borderRadius:10, padding:8, marginBottom:10, fontSize:10, color:D.textSub }}>
          <span style={{ color:D.gold, fontWeight:700 }}>WHS oficial</span> · CR 27.45 · Slope 106 · Par 29 · SI configurado · No modifica HC actual
        </div>
        {loading && <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>Calculando HI WHS para {jugadores.length} jugadores...</div></Card>}
        {!loading && tab === "perfil" && (
          <Card>
            <SLabel>Jugador</SLabel>
            <div style={{ display:"flex", flexDirection:"column", gap:0 }}>
              {jugadores.slice().sort((a,b)=>a.name.localeCompare(b.name)).map((j, idx) => {
                const sel = jugadorSel === j.name;
                const pidNum = j.id ? String(j.id).replace(/\D/g,"").padStart(6,"0") : null;
                return (
                  <button key={j.id||j.name} onClick={() => {
                    seleccionar(j.name);
                    setTimeout(() => whsStatsRef.current?.scrollIntoView({ behavior:"smooth", block:"start" }), 80);
                  }}
                    style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", border:"none", borderBottom:`1px solid ${D.border}`, background:sel?D.goldDim:"transparent", cursor:"pointer", textAlign:"left", width:"100%" }}>
                    <div style={{ width:22, height:22, borderRadius:"50%", background:sel?D.gold:D.border, display:"flex", alignItems:"center", justifyContent:"center", fontSize:10, fontWeight:800, color:sel?"#000":D.textSub, flexShrink:0 }}>
                      {idx+1}
                    </div>
                    <div style={{ fontSize:10, fontWeight:700, color:sel?D.gold:pidNum?D.textSub:D.border, background:sel?"transparent":D.surface, border:`1px solid ${sel?D.gold:D.border}`, borderRadius:6, padding:"2px 6px", flexShrink:0, fontFamily:"monospace", minWidth:60, textAlign:"center" }}>
                      {pidNum || "—"}
                    </div>
                    <div style={{ fontSize:13, fontWeight:sel?800:500, color:sel?D.gold:D.text, flex:1 }}>{j.name}</div>
                    {sel && <div style={{ fontSize:11, color:D.gold }}>▼</div>}
                  </button>
                );
              })}
            </div>
          </Card>
        )}
        <div ref={whsStatsRef} style={{ scrollMarginTop:8 }} />
        {tab === "perfil" && whsResult && jugadorSel && (<>
            <Card style={{ border:"1px solid "+D.gold+"44" }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                <div>
                  <div style={{ fontSize:16, fontWeight:900 }}>{jugadorSel}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>La Huerta · CR 54.9 · Slope 106 · Par 29</div>
                </div>
                <div style={{ textAlign:"right" }}>
                  <div style={{ fontSize:10, color:D.textSub }}>HANDICAP INDEX WHS</div>
                  <div style={{ fontSize:36, fontWeight:900, color:D.gold }}>{whsResult.currentHI != null ? fmt1(whsResult.currentHI) : "--"}</div>
                </div>
              </div>
              <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr", gap:8, marginBottom:8 }}>
                {[["Low HI", fmt1(whsResult.lowHI)], ["Rondas", whsResult.records.length], ["Hoyos", whsResult.totalHoyosAcumulados]].map(([l,v]) => (
                  <div key={l} style={{ background:D.surface, borderRadius:8, padding:"8px 10px", textAlign:"center" }}>
                    <div style={{ fontSize:9, color:D.textSub, textTransform:"uppercase" }}>{l}</div>
                    <div style={{ fontSize:18, fontWeight:700 }}>{v}</div>
                  </div>
                ))}
              </div>
              {!whsResult.hiEstablecido && (
                <div style={{ padding:8, background:D.redBg, borderRadius:8, fontSize:11, color:D.danger }}>
                  {"HI no establecido aun — se necesitan 54 hoyos (" + whsResult.totalHoyosAcumulados + "/54)"}
                </div>
              )}
            </Card>
            <Card>
              <SLabel>Scoring Record WHS</SLabel>
              <div style={{ fontSize:10, color:D.textSub, marginBottom:8 }}>Toca una ronda para ver el detalle (Audit Trail)</div>
              {whsResult.records.slice().reverse().map((r, i) => (
                <div key={i} onClick={() => setDetailIdx(detailIdx===i?null:i)} style={{ padding:"10px 0", borderBottom:"1px solid "+D.border, cursor:"pointer" }}>
                  <div style={{ display:"flex", justifyContent:"space-between" }}>
                    <div>
                      <div style={{ fontSize:12, fontWeight:700 }}>{r.fecha || "--"}</div>
                      <div style={{ fontSize:10, color:D.textSub }}>
                        {"Bruto: "+r.scoreOriginal+" | Diff 9h: "+(r.diff9!=null?fmt1(r.diff9):"--")+(r.diff18!=null?" | Diff 18h: "+fmt1(r.diff18):"")+(r.esrReduction?" | ESR: "+r.esrReduction:"")}
                      </div>
                      {r.advertencias && r.advertencias.length > 0 && (
                        <div style={{ fontSize:10, color:"#DDAA00" }}>{"⚠ "+r.advertencias.join(" | ")}</div>
                      )}
                      {!r.elegible && r.motivos && (
                        <div style={{ fontSize:10, color:D.danger }}>{"✗ "+r.motivos.join(" | ")}</div>
                      )}
                      {r.nota && r.elegible && <div style={{ fontSize:10, color:D.textSub, fontStyle:"italic" }}>{r.nota}</div>}
                    </div>
                    <div style={{ textAlign:"right" }}>
                      {r.hiDespues!=null && <div style={{ fontSize:13, fontWeight:900, color:D.gold }}>{"HI "+fmt1(r.hiDespues)}</div>}
                      {r.softCapApplied && <div style={{ fontSize:9, color:D.danger }}>Soft Cap</div>}
                      {r.hardCapApplied && <div style={{ fontSize:9, color:D.danger }}>Hard Cap</div>}
                    </div>
                  </div>
                   {detailIdx===i && (
                     <div style={{ marginTop:8, background:D.surface, borderRadius:8, padding:10, fontSize:11 }}>
                       <div style={{ fontWeight:700, color:D.gold, marginBottom:6 }}>Audit Trail — Detalle WHS</div>
                       {[
                         ["Fecha", r.fecha || "--"],
                         ["Score original", r.scoreOriginal != null ? r.scoreOriginal : "--"],
                         ["Score ajustado", r.scoreAjustado != null ? String(r.scoreAjustado) : "No calculado"],
                         ["Course Handicap 9h", r.ch9 != null ? r.ch9 : "--"],
                         ["Score neto total", r.scoreNetoTotal != null ? r.scoreNetoTotal : "--"],
                         ["Course Rating", r.courseRating || "--"],
                         ["Slope Rating", r.slopeRating || "--"],
                         ["Par", r.par || "--"],
                         ["PCC", r.pcc != null ? r.pcc : "NULL - no disponible"],
                         ["Diff 9 hoyos", r.diff9 != null ? fmt1(r.diff9) : "No calculado"],
                         ["Expected Diff 9h", r.expectedDiff9 != null ? fmt1(r.expectedDiff9) : r.scoreType === "9H-INICIAL" ? "N/A (inicial)" : "--"],
                         ["Diff 18 hoyos", r.diff18 != null ? fmt1(r.diff18) : r.scoreType === "9H-INICIAL" ? "N/A (inicial)" : "--"],
                         ["Tipo score", r.scoreType || "--"],
                         ["Elegible WHS", r.elegible === false ? "No" : "Si"],
                         ["HI antes", r.hiAntes != null ? fmt1(r.hiAntes) : "No establecido"],
                         ["HI despues", r.hiDespues != null ? fmt1(r.hiDespues) : "No calculado"],
                         ["Low HI", r.lowHI != null ? fmt1(r.lowHI) : "--"],
                         ["ESR", r.esrReduction ? String(r.esrReduction) : "Ninguno"],
                         ["Soft Cap", r.softCapApplied ? "Si" : "No"],
                         ["Hard Cap", r.hardCapApplied ? "Si" : "No"],
                         ["Stroke Index", "Configurado"],
                       ].map(([label, val]) => (
                         <div key={label} style={{ display:"flex", justifyContent:"space-between", padding:"3px 0", borderBottom:"1px solid "+D.border+"44" }}>
                           <span style={{ color:D.textSub }}>{label}</span>
                           <span style={{ fontWeight:600 }}>{val}</span>
                         </div>
                       ))}
                       {r.nota && <div style={{ marginTop:6, padding:6, background:"#1A1A00", borderRadius:6, fontSize:10, color:"#DDAA00" }}>{r.nota}</div>}
                       {r.detalleHoyos && r.detalleHoyos.length > 0 && (
                         <div style={{ marginTop:8 }}>
                           <div style={{ fontSize:10, fontWeight:700, color:D.gold, marginBottom:4 }}>Detalle por hoyo</div>
                           <div style={{ overflowX:"auto" }}>
                             <table style={{ width:"100%", borderCollapse:"collapse", fontSize:10 }}>
                               <thead>
                                 <tr style={{ borderBottom:"1px solid "+D.border }}>
                                   {["Hoyo","SI","Par","Bruto","HC","NDB","Ajust","Neto","Cap"].map(h => (
                                     <td key={h} style={{ padding:"3px 4px", textAlign:"center", color:D.textSub, fontWeight:700 }}>{h}</td>
                                   ))}
                                 </tr>
                               </thead>
                               <tbody>
                                 {r.detalleHoyos.map((h, hi) => (
                                   <tr key={hi} style={{ background: h.ndbAplicado ? "#C6282822" : "transparent" }}>
                                     <td style={{ padding:"3px 4px", textAlign:"center" }}>{h.hoyo}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", color:D.textSub }}>{h.strokeIndex}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center" }}>{h.par}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", fontWeight:700 }}>{h.scoreOriginal}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", color:D.gold }}>{h.golpesHC > 0 ? "+"+h.golpesHC : "-"}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", color:D.danger }}>{h.ndb}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", color: h.ndbAplicado ? D.danger : D.text }}>{h.scoreAjustado}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center", color:D.success }}>{h.scoreNeto}</td>
                                     <td style={{ padding:"3px 4px", textAlign:"center" }}>{h.ndbAplicado ? "✓" : ""}</td>
                                   </tr>
                                 ))}
                               </tbody>
                             </table>
                           </div>
                         </div>
                       )}
                     </div>
                   )}
                </div>
              ))}
            </Card>
          </>
        )}

        {/* ── TAB: EVOLUCIÓN ── */}
        {tab === "grafica" && !loading && (() => {
          const jugadorActivo = jugadorSel;
          return (
            <>
              {!jugadorActivo && (
                <Card>
                  <SLabel>Seleccionar jugador</SLabel>
                  <div style={{ display:"flex", flexDirection:"column", gap:0 }}>
                    {jugadores.slice().sort((a,b)=>a.name.localeCompare(b.name)).map((j, idx) => {
                      const sel = jugadorSel === j.name;
                      const pidNum = j.id ? String(j.id).replace(/\D/g,"").padStart(6,"0") : null;
                      return (
                        <button key={j.id||j.name} onClick={() => seleccionar(j.name)}
                          style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", border:"none", borderBottom:`1px solid ${D.border}`, background:sel?D.goldDim:"transparent", cursor:"pointer", textAlign:"left", width:"100%" }}>
                          <div style={{ width:22, height:22, borderRadius:"50%", background:sel?D.gold:D.border, display:"flex", alignItems:"center", justifyContent:"center", fontSize:10, fontWeight:800, color:sel?"#000":D.textSub, flexShrink:0 }}>
                            {idx+1}
                          </div>
                          <div style={{ fontSize:10, fontWeight:700, color:sel?D.gold:pidNum?D.textSub:D.border, background:sel?"transparent":D.surface, border:`1px solid ${sel?D.gold:D.border}`, borderRadius:6, padding:"2px 6px", flexShrink:0, fontFamily:"monospace", minWidth:60, textAlign:"center" }}>
                            {pidNum || "—"}
                          </div>
                          <div style={{ fontSize:13, fontWeight:sel?800:500, color:sel?D.gold:D.text, flex:1 }}>{j.name}</div>
                          {sel && <div style={{ fontSize:11, color:D.gold }}>▼</div>}
                        </button>
                      );
                    })}
                  </div>
                </Card>
              )}
              {jugadorActivo && whsResult && (() => {
                // Datos para la gráfica: rondas con HI calculado
                const puntos = whsResult.records
                  .filter(r => r.hiDespues != null)
                  .map(r => ({ fecha: r.fecha || "", hi: r.hiDespues, lowHI: r.lowHI }));
                if (puntos.length < 2) return (
                  <Card><div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:12 }}>
                    Se necesitan más rondas para mostrar la evolución del HI
                  </div></Card>
                );
                // SVG chart
                const W = 340, H = 200, padL = 40, padR = 12, padT = 20, padB = 36;
                const hiVals = puntos.map(p => p.hi);
                const minV = Math.max(0, Math.min(...hiVals) - 2);
                const maxV = Math.min(54, Math.max(...hiVals) + 2);
                const xStep = (W - padL - padR) / Math.max(puntos.length - 1, 1);
                const yScale = (H - padT - padB) / (maxV - minV);
                const px = i => padL + i * xStep;
                const py = v => H - padB - (v - minV) * yScale;
                const polyline = puntos.map((p, i) => px(i) + "," + py(p.hi)).join(" ");
                const lowLine = puntos.filter(p => p.lowHI != null);
                const polyLow = lowLine.map((p, i) => {
                  const orig = puntos.indexOf(p);
                  return px(orig) + "," + py(p.lowHI);
                }).join(" ");
                const current = whsResult.currentHI;
                const low = whsResult.lowHI;
                const trend = puntos.length >= 3
                  ? puntos[puntos.length-1].hi - puntos[puntos.length-3].hi
                  : 0;
                return (
                  <>
                    <Card style={{ border:"1px solid "+D.gold+"44" }}>
                      <div style={{ display:"flex", justifyContent:"space-between", marginBottom:12 }}>
                        <div>
                          <div style={{ fontSize:15, fontWeight:900 }}>{jugadorActivo}</div>
                          <div style={{ fontSize:11, color:D.textSub }}>
                            {trend > 0.5 ? "📈 Subiendo" : trend < -0.5 ? "📉 Bajando" : "➡️ Estable"}
                            {" · " + puntos.length + " actualizaciones de HI"}
                          </div>
                        </div>
                        <div style={{ textAlign:"right" }}>
                          <div style={{ fontSize:28, fontWeight:900, color:D.gold }}>{fmt1(current)}</div>
                          <div style={{ fontSize:10, color:D.textSub }}>{"Low: " + fmt1(low)}</div>
                        </div>
                      </div>
                      <div style={{ overflowX:"auto" }}>
                        <svg width={W} height={H} style={{ display:"block" }}>
                          {/* Grid */}
                          {[0,1,2,3,4].map(i => {
                            const v = minV + (maxV - minV) * i / 4;
                            return (
                              <g key={i}>
                                <line x1={padL} y1={py(v)} x2={W-padR} y2={py(v)} stroke={D.border} strokeWidth="1" />
                                <text x={padL-4} y={py(v)+4} textAnchor="end" fontSize="9" fill={D.textSub}>{v.toFixed(0)}</text>
                              </g>
                            );
                          })}
                          {/* Low HI line */}
                          {lowLine.length > 1 && (
                            <polyline points={polyLow} fill="none" stroke={D.gold} strokeWidth="1" strokeDasharray="4,3" opacity="0.5" />
                          )}
                          {/* HI line */}
                          <polyline points={polyline} fill="none" stroke="#4CAF50" strokeWidth="2.5" strokeLinejoin="round" />
                          {/* Dots */}
                          {puntos.map((p, i) => (
                            <g key={i}>
                              <circle cx={px(i)} cy={py(p.hi)} r="3.5" fill="#4CAF50" stroke={D.surface} strokeWidth="1.5" />
                              {(i === 0 || i === puntos.length-1 || i % Math.max(1, Math.floor(puntos.length/5)) === 0) && (
                                <text x={px(i)} y={H-padB+14} textAnchor="middle" fontSize="8" fill={D.textSub}>
                                  {p.fecha ? p.fecha.split("/").slice(0,2).join("/") : i+1}
                                </text>
                              )}
                            </g>
                          ))}
                          {/* Labels */}
                          <text x={padL+4} y={padT-4} fontSize="9" fill="#4CAF50">HI WHS</text>
                          <text x={W-padR-4} y={padT-4} textAnchor="end" fontSize="9" fill={D.gold} opacity="0.7">Low HI</text>
                        </svg>
                      </div>
                      <div style={{ display:"flex", gap:12, marginTop:4, fontSize:10, color:D.textSub }}>
                        <span style={{ display:"flex", alignItems:"center", gap:4 }}>
                          <span style={{ display:"inline-block", width:16, height:2, background:"#4CAF50" }}></span>HI WHS
                        </span>
                        <span style={{ display:"flex", alignItems:"center", gap:4 }}>
                          <span style={{ display:"inline-block", width:16, height:1, background:D.gold, opacity:0.7 }}></span>Low HI
                        </span>
                      </div>
                    </Card>
                    {/* Historial numérico */}
                    <Card>
                      <SLabel>Historial de HI</SLabel>
                      <div style={{ overflowX:"auto" }}>
                        <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11 }}>
                          <thead>
                            <tr style={{ borderBottom:"1px solid "+D.border }}>
                              {["Fecha","Score","Diff 9h","Diff 18h","HI","Low HI","Cap"].map(h => (
                                <td key={h} style={{ padding:"5px 4px", textAlign:"center", color:D.textSub, fontWeight:700, fontSize:10 }}>{h}</td>
                              ))}
                            </tr>
                          </thead>
                          <tbody>
                            {whsResult.records.slice().reverse().map((r, i) => (
                              <tr key={i} style={{ borderBottom:"1px solid "+D.border+"44", background:i===0?D.goldDim+"22":"transparent" }}>
                                <td style={{ padding:"4px", textAlign:"center", fontSize:10 }}>{r.fecha || "--"}</td>
                                <td style={{ padding:"4px", textAlign:"center", fontWeight:700 }}>{r.scoreOriginal ?? "--"}</td>
                                <td style={{ padding:"4px", textAlign:"center", color:D.textSub }}>{r.diff9 != null ? fmt1(r.diff9) : "--"}</td>
                                <td style={{ padding:"4px", textAlign:"center" }}>{r.diff18 != null ? fmt1(r.diff18) : "--"}</td>
                                <td style={{ padding:"4px", textAlign:"center", fontWeight:900, color:r.hiDespues != null ? D.gold : D.textDim }}>
                                  {r.hiDespues != null ? fmt1(r.hiDespues) : "--"}
                                </td>
                                <td style={{ padding:"4px", textAlign:"center", color:D.textSub, fontSize:10 }}>{r.lowHI != null ? fmt1(r.lowHI) : "--"}</td>
                                <td style={{ padding:"4px", textAlign:"center", fontSize:10, color:D.danger }}>
                                  {r.softCapApplied ? "S" : r.hardCapApplied ? "H" : ""}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </Card>
                  </>
                );
              })()}
            </>
          );
        })()}

        {/* ── TAB: CLASIFICACIÓN WHS ── */}
        {tab === "comparativa" && !loading && (() => {
          const ranking = jugadores
            .map(j => {
              const r = allResults[j.name];
              return {
                name: j.name,
                hcActual: j.hc,
                hi: r?.currentHI ?? null,
                lowHI: r?.lowHI ?? null,
                hiEstablecido: r?.hiEstablecido ?? false,
                totalHoyos: r?.totalHoyosAcumulados ?? 0,
                rondas: r?.records?.length ?? 0,
              };
            })
            .sort((a, b) => {
              // Primero los que tienen HI, ordenados por HI ascendente
              if (a.hi != null && b.hi != null) return a.hi - b.hi;
              if (a.hi != null) return -1;
              if (b.hi != null) return 1;
              return b.totalHoyos - a.totalHoyos;
            });

          return (
            <>
            <Card>
              <SLabel>🏆 Clasificación WHS — La Huerta</SLabel>
              <div style={{ fontSize:10, color:D.textSub, marginBottom:10 }}>
                Ordenado por Handicap Index WHS (menor = mejor). HC actual en gris.
              </div>
              {ranking.map((p, pos) => (
                <div key={p.name} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 0", borderBottom:"1px solid "+D.border }}>
                  <div style={{ width:24, height:24, borderRadius:"50%",
                    background: p.hi != null ? (pos===0?D.goldDim:D.surface) : "transparent",
                    border:"1px solid "+(p.hi != null ? (pos===0?D.gold:D.border) : D.border),
                    display:"flex", alignItems:"center", justifyContent:"center",
                    fontSize:11, fontWeight:900, color:pos===0?D.gold:D.textSub }}>
                    {p.hi != null ? pos+1 : "-"}
                  </div>
                  <Avatar name={p.name} id={p.name} size={30} />
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:700 }}>{p.name}</div>
                    <div style={{ fontSize:10, color:D.textSub }}>
                      {p.hiEstablecido
                        ? ("HC app: " + p.hcActual + " · Low WHS: " + (p.lowHI != null ? fmt1(p.lowHI) : "--") + " · " + p.rondas + " rondas")
                        : ("Acumulando: " + p.totalHoyos + "/54 hoyos")}
                    </div>
                  </div>
                  <div style={{ textAlign:"right" }}>
                    {p.hi != null ? (
                      <>
                        <div style={{ fontSize:20, fontWeight:900, color:pos===0?D.gold:"#4CAF50" }}>{fmt1(p.hi)}</div>
                        <div style={{ fontSize:9, color:D.textSub }}>HI WHS</div>
                      </>
                    ) : (
                      <div style={{ fontSize:11, color:D.textDim }}>Sin HI</div>
                    )}
                  </div>
                  {p.hi != null && Math.abs(p.hi - p.hcActual) > 1 && (
                    <div style={{ fontSize:9, padding:"2px 6px", borderRadius:8, background: p.hi > p.hcActual ? D.redBg : "#1A2A1A", color: p.hi > p.hcActual ? D.danger : "#4CAF50", fontWeight:700 }}>
                      {p.hi > p.hcActual ? "+" : ""}{(p.hi - p.hcActual).toFixed(1)}
                    </div>
                  )}
                </div>
              ))}
            </Card>
            <button onClick={() => {
              const fecha = new Date().toLocaleDateString('es-MX', {day:'2-digit',month:'2-digit',year:'numeric'});
              const conHI = ranking.filter(p => p.hi != null);
              const sinHI = ranking.filter(p => p.hi == null);
              const rows = conHI.map((p, i) => {
                const diff = p.hi - p.hcActual;
                const difStr = Math.abs(diff) >= 0.5
                  ? " (" + (diff > 0 ? "+" : "") + diff.toFixed(1) + " vs HC)"
                  : "";
                return (i+1) + ". " + p.name + " — HC " + p.hcActual + "  — HI " + fmt1(p.hi) + difStr;
              });
              const lines = [
                "🏌️ *H19 Golf — Clasificación WHS*",
                "_" + fecha + " · La Huerta · CR 27.45 · Slope 106_",
                "",
                ...rows,
                ...(sinHI.length > 0 ? ["", "*En progreso:*", ...sinHI.map(p => "⏳ " + p.name + " — " + p.totalHoyos + "/54 hoyos")] : []),
                "",
                "📱 h19golf.netlify.app",
              ].join("\n");
              window.open("https://wa.me/?text=" + encodeURIComponent(lines), "_blank");
            }} style={{ width:"100%", padding:"12px", border:"none", borderRadius:12, background:"#25D366", color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer", marginTop:10 }}>
              💬 Compartir clasificación WHS
            </button>
            </>
          );
        })()}

      </div>
    </div>
  );
}


function EstadisticasScreen({ onExit, appStyle }) {
  const [rondas, setRondas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [jugadorSel, setJugadorSel] = useState(null);
  const [nRondas, setNRondas] = useState(10);
  const [campoFiltro, setCampoFiltro] = useState("todos");
  const [whsHI, setWhsHI] = useState(null);
  const [rondaExpandida, setRondaExpandida] = useState(null); // índice de la ronda expandida en historial
  // ── Marcas por Grupo ──
  const [tabEst, setTabEst] = useState("jugador"); // "jugador" | "grupo" | "tarjetas" | "ric"
  const [grupos, setGrupos] = useState([]);
  const [grupoSel, setGrupoSel] = useState(null);
  const [nRondasGrupo, setNRondasGrupo] = useState(10);
  // ── RIC tab ──
  const [ricRanking, setRicRanking] = useState(null);
  const [loadingRIC, setLoadingRIC] = useState(false);

  useEffect(() => {
    get(clubRef("grupos")).then(snap => {
      if (!snap.exists()) return;
      const data = snap.val();
      const arr = Object.entries(data).map(([k,v]) => ({
        _key: k,
        nombre: v.nombre || k,
        miembros: v.miembros ? Object.entries(v.miembros).map(([id,m]) => ({ id, nombre: m.nombre||m.name||id })) : [],
      })).filter(g => g.miembros.length > 0).sort((a,b) => a.nombre.localeCompare(b.nombre));
      setGrupos(arr);
    }).catch(() => {});
  }, []);

  useEffect(() => {
    get(clubRef("historial")).then(snap => {
      if (!snap.exists()) { setLoading(false); return; }
      const data = snap.val();
      const arr = Object.values(data)
        .filter(d => d.jugadores && d.playerNames && d.scoresPorHoyo)
        .sort((a,b) => (b.fechaTs||0) - (a.fechaTs||0));
      setRondas(arr);
      setLoading(false);
    }).catch(() => setLoading(false));
  }, []);

  // ── Cargar RIC cuando se activa el tab ──
  useEffect(() => {
    if (tabEst !== "ric") return;
    if (ricRanking !== null && ricRanking.length > 0) return; // ya calculado con datos
    setLoadingRIC(true);
    Promise.all([
      get(clubRef("historial")),
      get(clubRef("torneos")),
      get(clubRef("directorio")),
    ]).then(([histSnap, tornSnap, dirSnap]) => {
      const historial = histSnap.exists()
        ? Object.entries(histSnap.val()).map(([k,v]) => ({ ...v, rondaId: k }))
        : [];
      const historialTorneos = tornSnap.exists()
        ? Object.entries(tornSnap.val()).filter(([,v]) => v.status === "finalizado").map(([k,v]) => ({ ...v, id: k }))
        : [];
      // El directorio se guarda como { nextId, players: [...] }
      const dirVal = dirSnap.exists() ? dirSnap.val() : null;
      const dirData = dirVal ? (Array.isArray(dirVal.players) ? dirVal.players : []) : [];
      if (dirData.length === 0) { setLoadingRIC(false); setRicRanking([]); return; }
      const crudos = dirData.map(j => calcRIC(j, historial, historialTorneos, dirData));
      const normalizados = normalizarRICs(crudos);
      // Adjuntar nombre al resultado
      const conNombre = normalizados.map(r => {
        const jug = dirData.find(d => String(d.id) === String(r.jugadorId));
        return { ...r, nombre: jug ? (jug.nombre || jug.name || String(r.jugadorId)) : String(r.jugadorId), hc: jug?.hc ?? null };
      }).sort((a,b) => b.ric - a.ric);
      setRicRanking(conNombre);
      setLoadingRIC(false);
    }).catch(() => { setLoadingRIC(false); setRicRanking([]); });
  }, [tabEst]);

  // Construir índice de jugadores (clave = nombre, para compatibilidad con selector)
  // Cada entrada guardará también su id canónico cuando esté disponible
  const jugadoresIdx = {};
  rondas.forEach(r => {
    (r.playerNames||[]).forEach((name, pi) => {
      if (!jugadoresIdx[name]) jugadoresIdx[name] = [];
      // Si la ronda tiene playerIds, guardamos el id para búsquedas futuras
      const pid = r.playerIds ? r.playerIds[pi] : null;
      const bruto = r.jugadores?.[pi]?.bruto ?? (r.scoresPorHoyo?.[pi]?.reduce((a,b)=>a+b,0)||null);
      const hc = r.jugadores?.[pi]?.hc ?? 0;
      const neto = bruto !== null ? bruto - hc : null;
      // Recopilar marcas de este jugador por hoyo
      const marcasArr = Array.isArray(r.marcas) ? r.marcas : Object.values(r.marcas||{});
      const marcasJugador = {}; // hoyo index → {holeinone,eagle,birdie,oyes,regulation,holeout,sandy}
      marcasArr.forEach((h, hi) => {
        if (!h) return;
        const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
        const hData = {};
        MARCAS_MULTI.forEach(mk => { if (multi[pi]?.[mk.key]) hData[mk.key] = true; });
        if (h.oyes === pi) hData["oyes"] = true;
        if (h.regulation === pi) hData["regulation"] = true;
        if (Object.keys(hData).length > 0) marcasJugador[hi] = hData;
      });
      jugadoresIdx[name].push({
        fecha: r.fecha, fechaTs: r.fechaTs||0,
        campo: r.campo, nHoles: r.nHoles||18,
        bruto, hc, neto, pid,
        pars: r.pars,
        scores: r.scoresPorHoyo?.[pi],
        marcasJugador,
        playerOptsArr: r.playerOptsArr,
        piIdx: pi,
        tarjetasRonda: r.tarjetas||null,
      });
    });
  });

  // ID canónico por jugador (el primero que aparezca)
  const jugadorPidMap = {};
  Object.entries(jugadoresIdx).forEach(([nombre, rds]) => {
    const conPid = rds.find(r => r.pid);
    if (conPid) jugadorPidMap[nombre] = conPid.pid;
  });

  const todosJugadores = Object.keys(jugadoresIdx).sort();
  const todosCampos = [...new Set(rondas.map(r=>r.campo).filter(Boolean))].sort();
  const statsRef = React.useRef(null);

  // Stats de un jugador seleccionado
  const calcStats = (nombre) => {
    let rds = jugadoresIdx[nombre] || [];
    if (campoFiltro !== "todos") rds = rds.filter(r => r.campo === campoFiltro);
    rds = rds.slice(0, nRondas);
    if (rds.length === 0) return null;
    const conBruto = rds.filter(r => r.bruto !== null);
    const promBruto = conBruto.length > 0 ? Math.round(conBruto.reduce((a,r)=>a+r.bruto,0)/conBruto.length*10)/10 : null;
    const promNeto = conBruto.length > 0 ? Math.round(conBruto.reduce((a,r)=>a+r.neto,0)/conBruto.length*10)/10 : null;
    const mejorBruto = conBruto.length > 0 ? Math.min(...conBruto.map(r=>r.bruto)) : null;
    const peorBruto = conBruto.length > 0 ? Math.max(...conBruto.map(r=>r.bruto)) : null;
    // HC sugerido: promedio de los mejores diferentials
    // Differential = (bruto - par) donde par = suma de pars
    const diffs = conBruto.map(r => {
      const par = r.pars ? r.pars.reduce((a,b)=>a+b,0) : 72;
      return r.bruto - par;
    }).sort((a,b)=>a-b);
    const nBest = Math.max(1, Math.floor(diffs.length * 0.4)); // 40% mejores
    const hcSugerido = diffs.length > 0 ? Math.round(diffs.slice(0,nBest).reduce((a,b)=>a+b,0)/nBest) : null;
    // Marcas del jugador (en las rondas filtradas)
    const marcaConteos = {};
    MARCAS_MULTI.forEach(mk => { marcaConteos[mk.key] = 0; });
    marcaConteos["oyes"] = 0; marcaConteos["regulation"] = 0;
    let marcaPtsTotales = 0;
    rds.forEach(r => {
      const opts = r.playerOptsArr?.[r.piIdx];
      if (opts?.marcas === false) return;
      Object.values(r.marcasJugador||{}).forEach(hData => {
        [...MARCAS_MULTI, {key:"oyes",pts:1},{key:"regulation",pts:1}].forEach(mk => {
          if (hData[mk.key]) { marcaConteos[mk.key]++; marcaPtsTotales += mk.pts; }
        });
      });
    });
    const avgMarcaPts = rds.length > 0 ? Math.round(marcaPtsTotales / rds.length * 10) / 10 : 0;
    // Tarjetas del jugador
    const tarjetaConteos = {};
    TARJETAS.forEach(t => { tarjetaConteos[t.key] = 0; });
    let tarjetaTotal = 0;
    rds.forEach(r => {
      const opts = r.playerOptsArr?.[r.piIdx];
      if (opts?.tarjetas === false) return;
      const pi = r.piIdx;
      const tObj = r.tarjetasRonda || {};
      TARJETAS.forEach(t => {
        const val = tObj[t.key];
        if (t.key === "peorscore") {
          if (Array.isArray(val) ? val.includes(pi) : val === pi) { tarjetaConteos[t.key]++; tarjetaTotal++; }
        } else {
          if (val === pi) { tarjetaConteos[t.key]++; tarjetaTotal++; }
        }
      });
    });
    // Evolucion HC
    const evolucion = rds.map(r => ({ fecha:r.fecha, hc:r.hc, bruto:r.bruto, scores:r.scores, pars:r.pars, nHoles:r.nHoles, campo:r.campo, marcasJugador:r.marcasJugador||{} })).reverse();
    // Por campo
    const porCampo = {};
    (jugadoresIdx[nombre]||[]).forEach(r => {
      if (!r.campo) return;
      if (!porCampo[r.campo]) porCampo[r.campo] = [];
      if (r.bruto !== null) porCampo[r.campo].push(r.bruto);
    });
    const avgTarjetas = rds.length > 0 ? Math.round(tarjetaTotal / rds.length * 10) / 10 : 0;
    return { promBruto, promNeto, mejorBruto, peorBruto, hcSugerido, evolucion, porCampo, nRondas:conBruto.length, hcActual: rds[0]?.hc, marcaConteos, marcaPtsTotales, avgMarcaPts, tarjetaConteos, tarjetaTotal, avgTarjetas };
  };

  const stats = jugadorSel ? calcStats(jugadorSel) : null;

  // ── Calcular ranking de marcas para el grupo seleccionado ──
  // Cada jugador cuenta sus propias últimas N rondas (no las del grupo)
  const rankingMarcasGrupo = React.useMemo(() => {
    if (!grupoSel || rondas.length === 0) return null;
    const miembros = grupoSel.miembros;
    return miembros.map(m => {
      const mNombre = m.nombre.trim().toLowerCase();
      // 1. Todas las rondas donde participó este jugador (ya vienen ordenadas desc por fechaTs)
      const rondasDelJugador = rondas.filter(r => {
        const names = (r.playerNames||[]).map(n => n.trim().toLowerCase());
        const ids = r.playerIds||[];
        return ids.includes(m.id) || names.includes(mNombre);
      });
      // 2. Tomar las últimas N de este jugador
      const rondasN = rondasDelJugador.slice(0, nRondasGrupo);
      let ptsTotales = 0, rondasJugadas = 0;
      const conteos = {};
      MARCAS_MULTI.forEach(mk => { conteos[mk.key] = 0; });
      conteos["oyes"] = 0; conteos["regulation"] = 0;
      rondasN.forEach(r => {
        const names = (r.playerNames||[]).map(n => n.trim().toLowerCase());
        const ids = r.playerIds||[];
        let pi = -1;
        ids.forEach((id, i) => { if (id === m.id && pi === -1) pi = i; });
        if (pi === -1) names.forEach((n, i) => { if (n === mNombre && pi === -1) pi = i; });
        if (pi === -1) return;
        const opts = r.playerOptsArr?.[pi];
        if (opts?.marcas === false) return;
        rondasJugadas++;
        const marcasArr = Array.isArray(r.marcas) ? r.marcas : Object.values(r.marcas||{});
        marcasArr.forEach(h => {
          if (!h) return;
          const multi = Array.isArray(h.multi) ? h.multi : Object.values(h.multi||{});
          MARCAS_MULTI.forEach(mk => { if (multi[pi]?.[mk.key]) { conteos[mk.key]++; ptsTotales += mk.pts; } });
          if (h.oyes === pi) { conteos["oyes"]++; ptsTotales += 1; }
          if (h.regulation === pi) { conteos["regulation"]++; ptsTotales += 1; }
        });
      });
      const avgPts = rondasJugadas > 0 ? Math.round(ptsTotales / rondasJugadas * 10) / 10 : 0;
      return { nombre: m.nombre, id: m.id, ptsTotales, avgPts, rondasJugadas, totalRondasHist: rondasDelJugador.length, conteos };
    }).sort((a,b) => b.ptsTotales - a.ptsTotales);
  }, [grupoSel, rondas, nRondasGrupo]);

  // ── Calcular ranking de tarjetas para el grupo seleccionado ──
  const rankingTarjetasGrupo = React.useMemo(() => {
    if (!grupoSel || rondas.length === 0) return null;
    const miembros = grupoSel.miembros;
    return miembros.map(m => {
      const mNombre = m.nombre.trim().toLowerCase();
      const rondasDelJugador = rondas.filter(r => {
        const names = (r.playerNames||[]).map(n => n.trim().toLowerCase());
        const ids = r.playerIds||[];
        return ids.includes(m.id) || names.includes(mNombre);
      });
      const rondasN = rondasDelJugador.slice(0, nRondasGrupo);
      let tarjetaTotal = 0, rondasJugadas = 0;
      const conteos = {};
      TARJETAS.forEach(t => { conteos[t.key] = 0; });
      rondasN.forEach(r => {
        const names = (r.playerNames||[]).map(n => n.trim().toLowerCase());
        const ids = r.playerIds||[];
        let pi = -1;
        ids.forEach((id, i) => { if (id === m.id && pi === -1) pi = i; });
        if (pi === -1) names.forEach((n, i) => { if (n === mNombre && pi === -1) pi = i; });
        if (pi === -1) return;
        const opts = r.playerOptsArr?.[pi];
        if (opts?.tarjetas === false) return;
        rondasJugadas++;
        const tObj = r.tarjetas || {};
        TARJETAS.forEach(t => {
          const val = tObj[t.key];
          if (t.key === "peorscore") {
            if (Array.isArray(val) ? val.includes(pi) : val === pi) { conteos[t.key]++; tarjetaTotal++; }
          } else {
            if (val === pi) { conteos[t.key]++; tarjetaTotal++; }
          }
        });
      });
      const avgTarjetas = rondasJugadas > 0 ? Math.round(tarjetaTotal / rondasJugadas * 10) / 10 : 0;
      return { nombre: m.nombre, id: m.id, tarjetaTotal, avgTarjetas, rondasJugadas, totalRondasHist: rondasDelJugador.length, conteos };
    }).sort((a,b) => b.tarjetaTotal - a.tarjetaTotal);
  }, [grupoSel, rondas, nRondasGrupo]);

  return (
    <div style={{ ...appStyle, overflowY:"auto" }}>
      {/* Header */}
      <div style={{ background:`linear-gradient(135deg,#1A2A1A,#2E3D2E)`, padding:"14px 16px", display:"flex", alignItems:"center", gap:10 }}>
        <button onClick={onExit} style={{ background:"none", border:"none", color:D.gold, fontSize:22, cursor:"pointer" }}>{"<"}</button>
        <div style={{ flex:1 }}>
          <div style={{ fontSize:16, fontWeight:900, color:D.gold }}>📈 Estadísticas</div>
          <div style={{ fontSize:11, color:D.textSub }}>Historial de jugadores</div>
        </div>
      </div>

      {/* Tabs */}
      <div style={{ display:"flex", borderBottom:`2px solid ${D.border}`, background:D.surface }}>
        {[["jugador","👤 Por jugador"],["grupo","🏌️ Marcas"],["tarjetas","🃏 Tarjetas"],["ric","🎯 RIC"]].map(([k,lbl]) => (
          <button key={k} onClick={() => setTabEst(k)}
            style={{ flex:1, padding:"11px 4px", border:"none", background:"transparent", fontSize:11, fontWeight:tabEst===k?800:500, color:tabEst===k?D.gold:D.textSub, borderBottom:tabEst===k?`3px solid ${D.gold}`:"3px solid transparent", cursor:"pointer" }}>
            {lbl}
          </button>
        ))}
      </div>

      <div style={{ padding:"12px 12px 80px" }}>
        {loading && <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>Cargando historial...</div></Card>}

        {/* ── TAB MARCAS POR GRUPO ── */}
        {!loading && tabEst === "grupo" && (
          <>
            {grupos.length === 0 ? (
              <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No hay grupos configurados aún</div></Card>
            ) : (
              <>
                <Card>
                  <SLabel>Seleccionar grupo</SLabel>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:6, marginBottom:12 }}>
                    {grupos.map(g => (
                      <button key={g._key} onClick={() => setGrupoSel(grupoSel?._key===g._key ? null : g)}
                        style={{ padding:"7px 14px", border:`1px solid ${grupoSel?._key===g._key?D.gold:D.border}`, borderRadius:20, background:grupoSel?._key===g._key?D.goldDim:"transparent", color:grupoSel?._key===g._key?D.gold:D.textSub, fontSize:12, fontWeight:grupoSel?._key===g._key?700:400, cursor:"pointer" }}>
                        {g.nombre}
                      </button>
                    ))}
                  </div>
                  {grupoSel && (
                    <div>
                      <div style={{ fontSize:10, color:D.textSub, marginBottom:6, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>Últimas N rondas</div>
                      <div style={{ display:"flex", gap:6 }}>
                        {[5,10,15,20].map(n => (
                          <button key={n} onClick={() => setNRondasGrupo(n)}
                            style={{ padding:"6px 12px", border:`1px solid ${nRondasGrupo===n?D.gold:D.border}`, borderRadius:10, background:nRondasGrupo===n?D.goldDim:"transparent", color:nRondasGrupo===n?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>

                {grupoSel && rankingMarcasGrupo && rankingMarcasGrupo.length > 0 && (
                  <Card>
                    <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
                      <div>
                        <div style={{ fontSize:15, fontWeight:900, color:D.text }}>{grupoSel.nombre}</div>
                        <div style={{ fontSize:11, color:D.textSub }}>Últimas {nRondasGrupo} rondas por jugador</div>
                      </div>
                      <button onClick={() => {
                        const marcaCols = [...MARCAS_MULTI, {key:"oyes",label:"O'Yes"},{key:"regulation",label:"Regulation"}];
                        const encabezados = ["Pos","Jugador","Rondas","Pts Total","Avg Pts", ...marcaCols.map(m=>m.label.replace(/[^\w\s]/g,"").trim())];
                        const filas = [encabezados, ...rankingMarcasGrupo.map((j,idx) => [
                          idx+1, j.nombre, j.rondasJugadas, j.ptsTotales, j.avgPts,
                          ...marcaCols.map(m => j.conteos[m.key] ?? 0)
                        ])];
                        exportarCSV(`Marcas_${grupoSel.nombre}_${nRondasGrupo}rondas`, filas);
                      }} style={{ display:"flex", alignItems:"center", gap:5, padding:"7px 12px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                        📥 CSV
                      </button>
                    </div>
                    {/* Leyenda de puntos */}
                    <div style={{ display:"flex", flexWrap:"wrap", gap:5, marginBottom:14, padding:"8px 10px", background:D.bg, borderRadius:10 }}>
                      {[...MARCAS_MULTI, {key:"oyes",label:"⛳ O'Yes",pts:1},{key:"regulation",label:"✅ Regulation",pts:1}].map(mk => (
                        <div key={mk.key} style={{ fontSize:10, color:D.textSub, background:D.surface, border:`1px solid ${D.border}`, borderRadius:8, padding:"3px 7px" }}>
                          {mk.label} <span style={{ color:D.gold, fontWeight:700 }}>+{mk.pts}pt{mk.pts>1?"s":""}</span>
                        </div>
                      ))}
                    </div>
                    {/* Ranking */}
                    {rankingMarcasGrupo.map((j, idx) => (
                      <div key={j.id||j.nombre} style={{ display:"flex", flexDirection:"column", gap:4, padding:"10px 12px", marginBottom:8, background:idx===0?D.goldDim:idx===1?"#F0F4FF":idx===2?"#FFF4F0":D.bg, border:`1px solid ${idx===0?D.gold:D.border}`, borderRadius:12 }}>
                        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                          <div style={{ width:30, height:30, borderRadius:"50%", background:idx===0?"#B8860B":idx===1?"#78909C":idx===2?"#A0522D":"#CCC", display:"flex", alignItems:"center", justifyContent:"center", fontSize:14, fontWeight:900, color:"#fff", flexShrink:0 }}>
                            {idx===0?"🥇":idx===1?"🥈":idx===2?"🥉":<span style={{fontSize:12}}>{idx+1}</span>}
                          </div>
                          <div style={{ flex:1 }}>
                            <div style={{ fontSize:13, fontWeight:800, color:D.text }}>{j.nombre}</div>
                            <div style={{ fontSize:10, color:D.textSub }}>{j.rondasJugadas} de {Math.min(nRondasGrupo, j.totalRondasHist)} rondas · {j.totalRondasHist} en historial</div>
                          </div>
                          <div style={{ textAlign:"right" }}>
                            <div style={{ fontSize:22, fontWeight:900, color:idx===0?D.gold:D.text, lineHeight:1 }}>{j.ptsTotales}</div>
                            <div style={{ fontSize:10, color:D.textSub }}>pts · <span style={{ color:D.gold, fontWeight:700 }}>{j.avgPts}</span> avg</div>
                          </div>
                        </div>
                        {j.ptsTotales > 0 && (
                          <div style={{ display:"flex", flexWrap:"wrap", gap:5, paddingLeft:40, marginTop:2 }}>
                            {[...MARCAS_MULTI, {key:"oyes",label:"⛳ O'Yes",pts:1},{key:"regulation",label:"✅ Reg.",pts:1}]
                              .filter(mk => j.conteos[mk.key] > 0)
                              .map(mk => (
                                <div key={mk.key} style={{ fontSize:10, padding:"2px 8px", background:D.surface, border:`1px solid ${D.border}`, borderRadius:8, color:D.textSub }}>
                                  {mk.label} <span style={{ fontWeight:700, color:D.gold }}>×{j.conteos[mk.key]}</span>
                                </div>
                              ))
                            }
                          </div>
                        )}
                        {j.ptsTotales === 0 && <div style={{ fontSize:11, color:D.textDim, paddingLeft:40, fontStyle:"italic" }}>Sin marcas en este período</div>}
                      </div>
                    ))}
                  </Card>
                )}
                {grupoSel && (!rankingMarcasGrupo || rankingMarcasGrupo.length === 0) && (
                  <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No se encontraron rondas del grupo {grupoSel.nombre} en el historial</div></Card>
                )}
              </>
            )}
          </>
        )}

        {/* ── TAB TARJETAS POR GRUPO ── */}
        {!loading && tabEst === "tarjetas" && (
          <>
            {grupos.length === 0 ? (
              <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No hay grupos configurados aún</div></Card>
            ) : (
              <>
                <Card>
                  <SLabel>Seleccionar grupo</SLabel>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:6, marginBottom:12 }}>
                    {grupos.map(g => (
                      <button key={g._key} onClick={() => setGrupoSel(grupoSel?._key===g._key ? null : g)}
                        style={{ padding:"7px 14px", border:`1px solid ${grupoSel?._key===g._key?"#E57373":D.border}`, borderRadius:20, background:grupoSel?._key===g._key?"#E5737322":"transparent", color:grupoSel?._key===g._key?"#E57373":D.textSub, fontSize:12, fontWeight:grupoSel?._key===g._key?700:400, cursor:"pointer" }}>
                        {g.nombre}
                      </button>
                    ))}
                  </div>
                  {grupoSel && (
                    <div>
                      <div style={{ fontSize:10, color:D.textSub, marginBottom:6, fontWeight:700, textTransform:"uppercase", letterSpacing:1 }}>Últimas N rondas</div>
                      <div style={{ display:"flex", gap:6 }}>
                        {[5,10,15,20].map(n => (
                          <button key={n} onClick={() => setNRondasGrupo(n)}
                            style={{ padding:"6px 12px", border:`1px solid ${nRondasGrupo===n?"#E57373":D.border}`, borderRadius:10, background:nRondasGrupo===n?"#E5737322":"transparent", color:nRondasGrupo===n?"#E57373":D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </Card>
                {grupoSel && rankingTarjetasGrupo && rankingTarjetasGrupo.length > 0 && (
                  <Card>
                    <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:14 }}>
                      <div>
                        <div style={{ fontSize:15, fontWeight:900, color:D.text }}>{grupoSel.nombre}</div>
                        <div style={{ fontSize:11, color:D.textSub }}>Últimas {nRondasGrupo} rondas por jugador</div>
                      </div>
                      <button onClick={() => {
                        const encabezados = ["Pos","Jugador","Rondas","Total Tarjetas","Avg", ...TARJETAS.map(t=>t.label.replace(/[^\w\s]/g,"").trim())];
                        const filas = [encabezados, ...rankingTarjetasGrupo.map((j,idx) => [
                          idx+1, j.nombre, j.rondasJugadas, j.tarjetaTotal, j.avgTarjetas,
                          ...TARJETAS.map(t => j.conteos[t.key] ?? 0)
                        ])];
                        exportarCSV(`Tarjetas_${grupoSel.nombre}_${nRondasGrupo}rondas`, filas);
                      }} style={{ display:"flex", alignItems:"center", gap:5, padding:"7px 12px", border:"1px solid #E57373", borderRadius:8, background:"#E5737322", color:"#E57373", fontSize:12, fontWeight:700, cursor:"pointer" }}>
                        📥 CSV
                      </button>
                    </div>
                    <div style={{ display:"flex", flexWrap:"wrap", gap:5, marginBottom:14, padding:"8px 10px", background:D.bg, borderRadius:10 }}>
                      {TARJETAS.map(t => (
                        <div key={t.key} style={{ fontSize:10, color:D.textSub, background:D.surface, border:`1px solid ${D.border}`, borderRadius:8, padding:"3px 7px" }}>{t.label}</div>
                      ))}
                    </div>
                    {rankingTarjetasGrupo.map((j, idx) => (
                      <div key={j.id||j.nombre} style={{ display:"flex", flexDirection:"column", gap:4, padding:"10px 12px", marginBottom:8, background:idx===0?"#E5737322":D.bg, border:`1px solid ${idx===0?"#E57373":D.border}`, borderRadius:12 }}>
                        <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                          <div style={{ width:30, height:30, borderRadius:"50%", background:idx===0?"#B71C1C":idx===1?"#78909C":idx===2?"#A0522D":"#CCC", display:"flex", alignItems:"center", justifyContent:"center", fontSize:14, fontWeight:900, color:"#fff", flexShrink:0 }}>
                            {idx===0?"🥇":idx===1?"🥈":idx===2?"🥉":<span style={{fontSize:12}}>{idx+1}</span>}
                          </div>
                          <div style={{ flex:1 }}>
                            <div style={{ fontSize:13, fontWeight:800, color:D.text }}>{j.nombre}</div>
                            <div style={{ fontSize:10, color:D.textSub }}>{j.rondasJugadas} de {Math.min(nRondasGrupo, j.totalRondasHist)} rondas · {j.totalRondasHist} en historial</div>
                          </div>
                          <div style={{ textAlign:"right" }}>
                            <div style={{ fontSize:22, fontWeight:900, color:idx===0?"#E57373":D.text, lineHeight:1 }}>{j.tarjetaTotal}</div>
                            <div style={{ fontSize:10, color:D.textSub }}>tarjetas · <span style={{ color:"#E57373", fontWeight:700 }}>{j.avgTarjetas}</span> avg</div>
                          </div>
                        </div>
                        {j.tarjetaTotal > 0 && (
                          <div style={{ display:"flex", flexWrap:"wrap", gap:5, paddingLeft:40, marginTop:2 }}>
                            {TARJETAS.filter(t => j.conteos[t.key] > 0).map(t => (
                              <div key={t.key} style={{ fontSize:10, padding:"2px 8px", background:D.surface, border:`1px solid ${D.border}`, borderRadius:8, color:D.textSub }}>
                                {t.label} <span style={{ fontWeight:700, color:"#E57373" }}>×{j.conteos[t.key]}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        {j.tarjetaTotal === 0 && <div style={{ fontSize:11, color:D.textDim, paddingLeft:40, fontStyle:"italic" }}>Sin tarjetas en este período</div>}
                      </div>
                    ))}
                  </Card>
                )}
                {grupoSel && (!rankingTarjetasGrupo || rankingTarjetasGrupo.length === 0) && (
                  <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No se encontraron rondas del grupo {grupoSel.nombre} en el historial</div></Card>
                )}
              </>
            )}
          </>
        )}

        {/* ── TAB RIC ── */}
        {tabEst === "ric" && (
          <>
            {loadingRIC && (
              <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>Calculando RIC de todos los jugadores...</div></Card>
            )}
            {!loadingRIC && ricRanking !== null && ricRanking.length === 0 && (
              <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No hay jugadores en el directorio</div></Card>
            )}
            {!loadingRIC && ricRanking && ricRanking.length > 0 && (
              <>
                <Card>
                  <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:4 }}>
                    <div>
                      <div style={{ fontSize:15, fontWeight:900, color:D.text }}>Rating Integral de Competitividad</div>
                      <div style={{ fontSize:11, color:D.textSub }}>{ricRanking.length} jugadores · mayor a menor</div>
                    </div>
                    <button onClick={() => {
                      const encabezados = ["Pos","Jugador","HC","RIC","HC Int.","WHC","Score","Dom.","Rondas","Torneos","Confiabilidad"];
                      const filas = [encabezados, ...ricRanking.map((r,idx) => [
                        idx+1, r.nombre, r.hc ?? "", r.ric,
                        r.hiNorm ?? "", r.whcValido ? (r.whcNorm ?? "") : "",
                        r.scoreNorm ?? "", r.domNorm ?? "",
                        r.nRondas, r.nTorneos, r.confiabilidad
                      ])];
                      exportarCSV(`RIC_H19_${new Date().toISOString().slice(0,10)}`, filas);
                    }} style={{ display:"flex", alignItems:"center", gap:5, padding:"7px 12px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                      📥 CSV
                    </button>
                  </div>
                  <div style={{ fontSize:10, color:D.textDim, marginTop:6, padding:"6px 8px", background:D.bg, borderRadius:8 }}>
                    RIC = HC Interno (45%) + WHC (25%) + Score (20%) + Dominancia (10%) · escala 0–100
                  </div>
                </Card>
                {ricRanking.map((r, idx) => {
                  const confColor = r.confiabilidad === "alta" ? "#4CAF50" : r.confiabilidad === "media" ? "#FF9800" : "#9E9E9E";
                  const confLabel = r.confiabilidad === "alta" ? "●" : r.confiabilidad === "media" ? "◑" : "○";
                  const isTop3 = idx < 3;
                  const medalColor = idx===0?"#FFD700":idx===1?"#C0C0C0":"#CD7F32";
                  return (
                    <div key={r.jugadorId} style={{ padding:"10px 12px", marginBottom:6, background:isTop3?`${medalColor}18`:D.surface, border:`1px solid ${isTop3?medalColor:D.border}`, borderRadius:12 }}>
                      <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                        {/* Posición */}
                        <div style={{ width:30, height:30, borderRadius:"50%", background:isTop3?medalColor:"#555", display:"flex", alignItems:"center", justifyContent:"center", fontSize:isTop3?16:12, fontWeight:900, color:isTop3?"#000":"#fff", flexShrink:0 }}>
                          {idx===0?"🥇":idx===1?"🥈":idx===2?"🥉":idx+1}
                        </div>
                        {/* Nombre */}
                        <div style={{ flex:1 }}>
                          <div style={{ fontSize:14, fontWeight:800, color:D.text }}>{r.nombre}</div>
                          <div style={{ fontSize:10, color:D.textSub }}>
                            HC {r.hc ?? "—"} · {r.nRondas} ronda{r.nRondas!==1?"s":""}{r.nTorneos>0?` · ${r.nTorneos} torneo${r.nTorneos!==1?"s":""}`:""}
                            {" "}·{" "}<span style={{ color:confColor, fontWeight:700 }}>{confLabel} {r.confiabilidad}</span>
                          </div>
                        </div>
                        {/* RIC score */}
                        <div style={{ textAlign:"right", flexShrink:0 }}>
                          <div style={{ fontSize:24, fontWeight:900, color:isTop3?medalColor:D.gold, lineHeight:1 }}>{r.ric}</div>
                          <div style={{ fontSize:10, color:D.textSub }}>RIC</div>
                        </div>
                      </div>
                      {/* Componentes */}
                      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr 1fr 1fr", gap:4, marginTop:8, paddingTop:8, borderTop:`1px solid ${D.border}` }}>
                        {[
                          { lbl:"HC Int.", val:r.hiNorm, pct:Math.round((r.pesos?.hi??0.45)*100) },
                          { lbl:"WHC", val:r.whcValido ? r.whcNorm : "—", pct:Math.round((r.pesos?.whc??0)*100) },
                          { lbl:"Score", val:r.scoreNorm, pct:Math.round((r.pesos?.score??0.20)*100) },
                          { lbl:"Dom.", val:r.domNorm, pct:Math.round((r.pesos?.dom??0.10)*100) },
                        ].map(c => (
                          <div key={c.lbl} style={{ textAlign:"center", padding:"4px 2px", background:D.bg, borderRadius:6 }}>
                            <div style={{ fontSize:9, color:D.textSub, marginBottom:2 }}>{c.lbl}</div>
                            <div style={{ fontSize:13, fontWeight:800, color:D.text }}>{c.val === "—" ? "—" : c.val}</div>
                            <div style={{ fontSize:9, color:D.textDim }}>{c.pct}%</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </>
            )}
          </>
        )}

        {/* ── TAB POR JUGADOR (original) ── */}
        {!loading && tabEst === "jugador" && rondas.length === 0 && (
          <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No hay rondas guardadas aún</div></Card>
        )}

        {!loading && tabEst === "jugador" && rondas.length > 0 && (
          <>
            {/* Selector de jugador — lista alfabética con ID */}
            <Card>
              <SLabel>Seleccionar jugador</SLabel>
              <div style={{ display:"flex", flexDirection:"column", gap:0 }}>
                {todosJugadores.map((n, idx) => {
                  const pid = jugadorPidMap[n];
                  const pidNum = pid ? String(pid).replace(/\D/g,"").padStart(6,"0") : null;
                  const sel = jugadorSel === n;
                  return (
                    <button key={n} onClick={() => {
                      const nuevo = sel ? null : n;
                      setJugadorSel(nuevo);
                      if (nuevo) {
                        const res = whs_resumenJugador(nuevo, rondas);
                        setWhsHI(res?.currentHI ?? null);
                        setTimeout(() => statsRef.current?.scrollIntoView({ behavior:"smooth", block:"start" }), 80);
                      } else {
                        setWhsHI(null);
                      }
                    }}
                      style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 12px", border:"none", borderBottom:`1px solid ${D.border}`, background:sel?D.goldDim:"transparent", cursor:"pointer", textAlign:"left", width:"100%" }}>
                      {/* Número de posición */}
                      <div style={{ width:22, height:22, borderRadius:"50%", background:sel?D.gold:D.border, display:"flex", alignItems:"center", justifyContent:"center", fontSize:10, fontWeight:800, color:sel?"#000":D.textSub, flexShrink:0 }}>
                        {idx+1}
                      </div>
                      {/* ID badge */}
                      <div style={{ fontSize:10, fontWeight:700, color:sel?D.gold:pidNum?D.textSub:D.border, background:sel?"transparent":D.surface, border:`1px solid ${sel?D.gold:D.border}`, borderRadius:6, padding:"2px 6px", flexShrink:0, fontFamily:"monospace", minWidth:60, textAlign:"center" }}>
                        {pidNum ? pidNum : "—"}
                      </div>
                      {/* Nombre */}
                      <div style={{ fontSize:13, fontWeight:sel?800:500, color:sel?D.gold:D.text, flex:1 }}>{n}</div>
                      {sel && <div style={{ fontSize:11, color:D.gold }}>▼</div>}
                    </button>
                  );
                })}
              </div>
            </Card>

            {/* Ancla para scroll automático */}
            <div ref={statsRef} style={{ scrollMarginTop: 8 }} />

            {jugadorSel && (
              <>
                {/* Filtros */}
                <Card>
                  <div style={{ display:"flex", gap:8, alignItems:"center", flexWrap:"wrap" }}>
                    <div>
                      <div style={{ fontSize:10, color:D.textSub, marginBottom:4 }}>Rondas a considerar</div>
                      <div style={{ display:"flex", gap:4 }}>
                        {[5,10,15,20].map(n => (
                          <button key={n} onClick={() => setNRondas(n)}
                            style={{ padding:"5px 10px", border:"1px solid "+(nRondas===n?D.gold:D.border), borderRadius:12, background:nRondas===n?D.goldDim:"transparent", color:nRondas===n?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div style={{ flex:1 }}>
                      <div style={{ fontSize:10, color:D.textSub, marginBottom:4 }}>Campo</div>
                      <select value={campoFiltro} onChange={e=>setCampoFiltro(e.target.value)}
                        style={{ padding:"6px 10px", border:"1px solid "+D.border, borderRadius:10, background:D.surface, color:D.text, fontSize:12, width:"100%" }}>
                        <option value="todos">Todos los campos</option>
                        {todosCampos.map(c => <option key={c} value={c}>{CAMPOS[c]?.nombre||c}</option>)}
                      </select>
                    </div>
                  </div>
                </Card>

                {stats && (
                  <>
                    {/* Resumen principal */}
                    <Card>
                      <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:12 }}>
                        <div style={{ fontSize:16, fontWeight:900 }}>{jugadorSel}</div>
                        <div style={{ fontSize:11, color:D.textSub }}>{stats.nRondas} ronda{stats.nRondas!==1?"s":""}</div>
                      </div>
                      <div style={{ display:"grid", gridTemplateColumns:"1fr 1fr", gap:8, marginBottom:8 }}>
                        {[
                          { label:"Promedio bruto", val:stats.promBruto, color:D.text },
                          { label:"Promedio neto", val:stats.promNeto, color:D.text },
                          { label:"Mejor ronda", val:stats.mejorBruto, color:D.success },
                          { label:"Peor ronda", val:stats.peorBruto, color:D.danger },
                        ].map(({ label, val, color }) => (
                          <div key={label} style={{ background:D.surface, borderRadius:10, padding:"10px 12px" }}>
                            <div style={{ fontSize:10, color:D.textSub, marginBottom:2 }}>{label}</div>
                            <div style={{ fontSize:22, fontWeight:900, color }}>{val ?? "--"}</div>
                          </div>
                        ))}
                      </div>
                    </Card>

                    {/* HC */}
                    <Card style={{ border:"1px solid "+D.gold+"44" }}>
                      <SLabel>🎯 Handicap</SLabel>
                      <div style={{ display:"flex", gap:8 }}>
                        <div style={{ flex:1, background:D.surface, borderRadius:10, padding:"12px", textAlign:"center" }}>
                          <div style={{ fontSize:10, color:D.textSub, marginBottom:4 }}>HC actual</div>
                          <div style={{ fontSize:32, fontWeight:900, color:D.text }}>{stats.hcActual ?? "--"}</div>
                        </div>
                        <div style={{ flex:1, background:"#1A2A1A", border:"1px solid #4CAF5044", borderRadius:10, padding:"12px", textAlign:"center" }}>
                          <div style={{ fontSize:10, color:"#4CAF50", marginBottom:4 }}>HI WHS</div>
                          <div style={{ fontSize:32, fontWeight:900, color:"#4CAF50" }}>
                            {whsHI != null ? whsHI.toFixed(1) : "--"}
                          </div>
                          <div style={{ fontSize:9, color:D.textSub, marginTop:2 }}>World Handicap System</div>
                        </div>
                      </div>
                      {whsHI != null && stats.hcActual != null && Math.abs(whsHI - stats.hcActual) > 0.5 && (
                        <div style={{ marginTop:8, padding:"8px 12px", background:D.surface, borderRadius:8, fontSize:12, color:D.textSub }}>
                          {whsHI < stats.hcActual
                            ? "⬇️ WHS sugiere bajar HC de "+stats.hcActual+" a "+Math.round(whsHI)
                            : "⬆️ WHS sugiere subir HC de "+stats.hcActual+" a "+Math.round(whsHI)}
                        </div>
                      )}
                      {whsHI == null && (
                        <div style={{ marginTop:8, padding:"8px 12px", background:D.surface, borderRadius:8, fontSize:11, color:D.textSub }}>
                          HI WHS no establecido aún — se necesitan 54 hoyos en La Huerta
                        </div>
                      )}
                    </Card>

                    {/* Marcas del jugador */}
                    {stats.marcaPtsTotales > 0 && (
                      <Card>
                        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
                          <SLabel style={{ margin:0 }}>⭐ Marcas ({nRondas} rondas)</SLabel>
                          <div style={{ textAlign:"right" }}>
                            <span style={{ fontSize:20, fontWeight:900, color:D.gold }}>{stats.marcaPtsTotales}</span>
                            <span style={{ fontSize:11, color:D.textSub }}> pts · <span style={{ color:D.gold, fontWeight:700 }}>{stats.avgMarcaPts}</span> avg</span>
                          </div>
                        </div>
                        <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
                          {[...MARCAS_MULTI, {key:"oyes",label:"⛳ O'Yes",pts:1},{key:"regulation",label:"✅ Regulation",pts:1}]
                            .filter(mk => stats.marcaConteos[mk.key] > 0)
                            .map(mk => (
                              <div key={mk.key} style={{ padding:"5px 10px", background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, fontSize:11 }}>
                                <span style={{ color:D.textSub }}>{mk.label}</span>
                                <span style={{ fontWeight:800, color:D.gold, marginLeft:4 }}>×{stats.marcaConteos[mk.key]}</span>
                                <span style={{ color:D.textDim, fontSize:10, marginLeft:3 }}>({stats.marcaConteos[mk.key] * mk.pts}pt{stats.marcaConteos[mk.key] * mk.pts !== 1?"s":""})</span>
                              </div>
                            ))
                          }
                        </div>
                      </Card>
                    )}

                    {/* Tarjetas del jugador */}
                    {stats.tarjetaTotal > 0 && (
                      <Card>
                        <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
                          <SLabel style={{ margin:0 }}>🃏 Tarjetas ({nRondas} rondas)</SLabel>
                          <div style={{ textAlign:"right" }}>
                            <span style={{ fontSize:20, fontWeight:900, color:"#E57373" }}>{stats.tarjetaTotal}</span>
                            <span style={{ fontSize:11, color:D.textSub }}> total · <span style={{ color:"#E57373", fontWeight:700 }}>{stats.avgTarjetas ?? (stats.tarjetaTotal > 0 ? Math.round(stats.tarjetaTotal / stats.nRondas * 10) / 10 : 0)}</span> avg</span>
                          </div>
                        </div>
                        <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
                          {TARJETAS.filter(t => stats.tarjetaConteos[t.key] > 0).map(t => (
                            <div key={t.key} style={{ padding:"5px 10px", background:D.surface, border:`1px solid ${D.border}`, borderRadius:10, fontSize:11 }}>
                              <span style={{ color:D.textSub }}>{t.label}</span>
                              <span style={{ fontWeight:800, color:"#E57373", marginLeft:4 }}>×{stats.tarjetaConteos[t.key]}</span>
                            </div>
                          ))}
                        </div>
                      </Card>
                    )}

                    {/* Promedio por campo */}
                    {Object.keys(stats.porCampo).length > 0 && (
                      <Card>
                        <SLabel>⛳ Promedio por campo</SLabel>
                        {Object.entries(stats.porCampo).map(([campo, brutos]) => {
                          const prom = Math.round(brutos.reduce((a,b)=>a+b,0)/brutos.length*10)/10;
                          const mejor = Math.min(...brutos);
                          return (
                            <div key={campo} style={{ padding:"10px 0", borderBottom:"1px solid "+D.border }}>
                              <div style={{ display:"flex", justifyContent:"space-between", marginBottom:4 }}>
                                <div style={{ fontSize:13, fontWeight:700 }}>{CAMPOS[campo]?.nombre||campo}</div>
                                <div style={{ fontSize:13, fontWeight:900 }}>{prom} prom</div>
                              </div>
                              <div style={{ display:"flex", gap:12, fontSize:11, color:D.textSub }}>
                                <span>{"Mejor: "+mejor}</span>
                                <span>{brutos.length+" ronda"+(brutos.length!==1?"s":"")}</span>
                              </div>
                            </div>
                          );
                        })}
                      </Card>
                    )}

                    {/* Gráfica de evolución */}
                    {stats.evolucion.length >= 2 && (() => {
                      const datos = stats.evolucion.filter(r => r.bruto !== null);
                      if (datos.length < 2) return null;
                      const W = 320, H = 160, padL = 36, padR = 12, padT = 12, padB = 32;
                      const minVal = Math.min(...datos.map(r=>r.bruto)) - 2;
                      const maxVal = Math.max(...datos.map(r=>r.bruto)) + 2;
                      const xStep = (W - padL - padR) / (datos.length - 1);
                      const yScale = (H - padT - padB) / (maxVal - minVal);
                      const px = i => padL + i * xStep;
                      const py = v => H - padB - (v - minVal) * yScale;
                      const prom = stats.promBruto;
                      const polyline = datos.map((r,i) => px(i)+","+py(r.bruto)).join(" ");
                      return (
                        <Card>
                          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:8 }}>
                            <SLabel style={{ margin:0 }}>📈 Evolución de scores</SLabel>
                            <div style={{ fontSize:10, color:D.textSub }}>{"Prom: "+prom}</div>
                          </div>
                          <div style={{ overflowX:"auto" }}>
                            <svg width={W} height={H} style={{ display:"block" }}>
                              {/* Grid lines */}
                              {[0,1,2,3].map(i => {
                                const v = Math.round(minVal + (maxVal - minVal) * i / 3);
                                return (
                                  <g key={i}>
                                    <line x1={padL} y1={py(v)} x2={W-padR} y2={py(v)} stroke={D.border} strokeWidth="1" />
                                    <text x={padL-4} y={py(v)+4} textAnchor="end" fontSize="9" fill={D.textSub}>{v}</text>
                                  </g>
                                );
                              })}
                              {/* Promedio line */}
                              <line x1={padL} y1={py(prom)} x2={W-padR} y2={py(prom)} stroke={D.gold} strokeWidth="1" strokeDasharray="4,3" opacity="0.6" />
                              {/* Line */}
                              <polyline points={polyline} fill="none" stroke={D.success} strokeWidth="2" strokeLinejoin="round" />
                              {/* Dots + labels */}
                              {datos.map((r,i) => (
                                <g key={i}>
                                  <circle cx={px(i)} cy={py(r.bruto)} r="4" fill={D.success} stroke={D.surface} strokeWidth="2" />
                                  <text x={px(i)} y={H-padB+14} textAnchor="middle" fontSize="8" fill={D.textSub}>
                                    {r.fecha ? r.fecha.split("/").slice(0,2).join("/") : i+1}
                                  </text>
                                  <text x={px(i)} y={py(r.bruto)-8} textAnchor="middle" fontSize="9" fontWeight="700" fill={D.text}>{r.bruto}</text>
                                </g>
                              ))}
                            </svg>
                          </div>
                          <div style={{ display:"flex", gap:12, marginTop:4, fontSize:10, color:D.textSub }}>
                            <span style={{ display:"flex", alignItems:"center", gap:4 }}>
                              <span style={{ display:"inline-block", width:16, height:2, background:D.success }}></span>
                              Scores
                            </span>
                            <span style={{ display:"flex", alignItems:"center", gap:4 }}>
                              <span style={{ display:"inline-block", width:16, height:2, background:D.gold, opacity:0.6 }}></span>
                              {"Promedio ("+prom+")"}
                            </span>
                          </div>
                        </Card>
                      );
                    })()}

                    {/* Historial de rondas — interactivo */}
                    <Card>
                      <SLabel>📋 Últimas rondas</SLabel>
                      {stats.evolucion.slice().reverse().map((r, i) => {
                        const expanded = rondaExpandida === i;
                        const scores = r.scores || [];
                        const pars = r.pars || [];
                        const nH = r.nHoles || scores.length || 9;
                        const hoyos = Array.from({length: nH}, (_,h) => h);
                        // Calcular totales mitades
                        const front = scores.slice(0,9).reduce((a,b)=>a+(b||0),0);
                        const back = nH > 9 ? scores.slice(9).reduce((a,b)=>a+(b||0),0) : null;
                        const parFront = pars.slice(0,9).reduce((a,b)=>a+(b||0),0);
                        const parBack = nH > 9 ? pars.slice(9).reduce((a,b)=>a+(b||0),0) : null;
                        const hasMarcas = Object.keys(r.marcasJugador||{}).length > 0;
                        return (
                          <div key={i} style={{ borderBottom:`1px solid ${D.border}`, marginBottom:0 }}>
                            {/* Fila principal — toca para expandir */}
                            <div onClick={() => setRondaExpandida(expanded ? null : i)}
                              style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"10px 4px", cursor:"pointer" }}>
                              <div>
                                <div style={{ fontSize:12, fontWeight:700, color:D.text }}>{r.fecha||"Sin fecha"}{r.campo ? ` · ${CAMPOS[r.campo]?.nombre||r.campo}` : ""}</div>
                                <div style={{ display:"flex", gap:8, marginTop:2 }}>
                                  <span style={{ fontSize:10, color:D.textSub }}>HC {r.hc}</span>
                                  {hasMarcas && <span style={{ fontSize:10, color:D.gold }}>⭐ marcas</span>}
                                </div>
                              </div>
                              <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                                <div style={{ textAlign:"right" }}>
                                  <div style={{ fontSize:17, fontWeight:900, color:D.text }}>{r.bruto ?? "--"}</div>
                                  <div style={{ fontSize:10, color:D.textSub }}>tiros</div>
                                </div>
                                <div style={{ fontSize:14, color:D.textSub, transition:"transform 0.2s", transform:expanded?"rotate(90deg)":"rotate(0deg)" }}>▶</div>
                              </div>
                            </div>
                            {/* Scorecard desplegable */}
                            {expanded && (
                              <div style={{ paddingBottom:12, paddingTop:4 }}>
                                {scores.length > 0 ? (
                                  <div style={{ overflowX:"auto" }}>
                                    <table style={{ borderCollapse:"collapse", fontSize:11, width:"100%", minWidth: nH > 9 ? 480 : 260 }}>
                                      <thead>
                                        <tr>
                                          <td style={{ padding:"4px 6px", color:D.textSub, fontWeight:700, background:D.surface, borderRadius:"6px 0 0 0" }}>Hoyo</td>
                                          {hoyos.slice(0,Math.min(9,nH)).map(h => (
                                            <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub, background:D.surface, fontWeight:600 }}>{h+1}</td>
                                          ))}
                                          {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.surface, fontWeight:800 }}>OUT</td>}
                                          {nH > 9 && hoyos.slice(9).map(h => (
                                            <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub, background:D.surface, fontWeight:600 }}>{h+1}</td>
                                          ))}
                                          {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.surface, fontWeight:800 }}>IN</td>}
                                          <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, background:D.surface, fontWeight:800, borderRadius:"0 6px 0 0" }}>TOT</td>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {/* Pars */}
                                        {pars.length > 0 && (
                                          <tr>
                                            <td style={{ padding:"4px 6px", color:D.textSub, fontSize:10 }}>Par</td>
                                            {hoyos.slice(0,Math.min(9,nH)).map(h => (
                                              <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub }}>{pars[h]||"-"}</td>
                                            ))}
                                            {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{parFront}</td>}
                                            {nH > 9 && hoyos.slice(9).map(h => (
                                              <td key={h} style={{ padding:"4px 5px", textAlign:"center", color:D.textSub }}>{pars[h]||"-"}</td>
                                            ))}
                                            {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{parBack}</td>}
                                            <td style={{ padding:"4px 5px", textAlign:"center", color:D.gold, fontWeight:700 }}>{pars.reduce((a,b)=>a+(b||0),0)}</td>
                                          </tr>
                                        )}
                                        {/* Scores */}
                                        <tr>
                                          <td style={{ padding:"4px 6px", color:D.text, fontWeight:700 }}>Score</td>
                                          {hoyos.slice(0,Math.min(9,nH)).map(h => {
                                            const s = scores[h]; const p = pars[h];
                                            const diff = p ? s - p : null;
                                            const bg = diff === null ? "transparent" : diff <= -2 ? "#FFD70033" : diff === -1 ? "#4CAF5033" : diff === 0 ? "transparent" : diff === 1 ? "#FF980033" : "#F4433633";
                                            const col = diff === null ? D.text : diff <= -2 ? D.gold : diff === -1 ? D.success : diff === 0 ? D.text : diff === 1 ? "#FF9800" : D.danger;
                                            return <td key={h} style={{ padding:"3px 5px", textAlign:"center", fontWeight:800, color:col, background:bg, borderRadius:4 }}>{s??"-"}</td>;
                                          })}
                                          {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.text, fontWeight:800 }}>{front||"-"}</td>}
                                          {nH > 9 && hoyos.slice(9).map(h => {
                                            const s = scores[h]; const p = pars[h];
                                            const diff = p ? s - p : null;
                                            const bg = diff === null ? "transparent" : diff <= -2 ? "#FFD70033" : diff === -1 ? "#4CAF5033" : diff === 0 ? "transparent" : diff === 1 ? "#FF980033" : "#F4433633";
                                            const col = diff === null ? D.text : diff <= -2 ? D.gold : diff === -1 ? D.success : diff === 0 ? D.text : diff === 1 ? "#FF9800" : D.danger;
                                            return <td key={h} style={{ padding:"3px 5px", textAlign:"center", fontWeight:800, color:col, background:bg, borderRadius:4 }}>{s??"-"}</td>;
                                          })}
                                          {nH > 9 && <td style={{ padding:"4px 5px", textAlign:"center", color:D.text, fontWeight:800 }}>{back||"-"}</td>}
                                          <td style={{ padding:"4px 5px", textAlign:"center", fontWeight:900, color:D.text, fontSize:13 }}>{r.bruto??"-"}</td>
                                        </tr>
                                        {/* Marcas por hoyo */}
                                        {hasMarcas && (
                                          <tr>
                                            <td style={{ padding:"4px 6px", color:D.gold, fontSize:10, fontWeight:700 }}>⭐</td>
                                            {hoyos.slice(0,Math.min(9,nH)).map(h => {
                                              const hd = r.marcasJugador[h];
                                              const labels = hd ? [...MARCAS_MULTI,{key:"oyes",label:"O"},{key:"regulation",label:"R"}].filter(mk=>hd[mk.key]).map(mk=>mk.key==="holeinone"?"HIO":mk.key==="eagle"?"Egl":mk.key==="birdie"?"Bir":mk.key==="holeout"?"HO":mk.key==="sandy"?"Sdy":mk.key==="oyes"?"O'Y":mk.key==="regulation"?"Reg":"?") : [];
                                              return <td key={h} style={{ padding:"2px 3px", textAlign:"center", fontSize:9, color:D.gold, fontWeight:700 }}>{labels.join(" ")}</td>;
                                            })}
                                            {nH > 9 && <td></td>}
                                            {nH > 9 && hoyos.slice(9).map(h => {
                                              const hd = r.marcasJugador[h];
                                              const labels = hd ? [...MARCAS_MULTI,{key:"oyes",label:"O"},{key:"regulation",label:"R"}].filter(mk=>hd[mk.key]).map(mk=>mk.key==="holeinone"?"HIO":mk.key==="eagle"?"Egl":mk.key==="birdie"?"Bir":mk.key==="holeout"?"HO":mk.key==="sandy"?"Sdy":mk.key==="oyes"?"O'Y":mk.key==="regulation"?"Reg":"?") : [];
                                              return <td key={h} style={{ padding:"2px 3px", textAlign:"center", fontSize:9, color:D.gold, fontWeight:700 }}>{labels.join(" ")}</td>;
                                            })}
                                            {nH > 9 && <td></td>}
                                            <td></td>
                                          </tr>
                                        )}
                                      </tbody>
                                    </table>
                                    {/* Leyenda colores */}
                                    <div style={{ display:"flex", gap:8, marginTop:8, fontSize:10, color:D.textSub, flexWrap:"wrap" }}>
                                      <span style={{ color:D.gold }}>🟡 Eagle-</span>
                                      <span style={{ color:D.success }}>🟢 Birdie</span>
                                      <span style={{ color:"#FF9800" }}>🟠 Bogey</span>
                                      <span style={{ color:D.danger }}>🔴 Doble+</span>
                                    </div>
                                  </div>
                                ) : (
                                  <div style={{ fontSize:11, color:D.textSub, fontStyle:"italic", padding:"4px 0" }}>Scorecard no disponible para esta ronda</div>
                                )}
                              </div>
                            )}
                          </div>
                        );
                      })}
                    </Card>
                  </>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ─── ADMIN APP ────────────────────────────────────────────────
function AdminApp({ onExit, torneoConfig = null }) {
  const [screen, setScreen] = useState(() => {
    if (!torneoConfig) return "dir";
    if (torneoConfig.rondaActiva) return "torneo-resume"; // ronda en curso, retomar
    if (torneoConfig.playersPreasignados?.length >= 1) return "score-torneo-init";
    return "grupo-nombre";
  });
  const [grupoNombre, setGrupoNombre] = useState("");
  const [dir, setDir] = useState([]);
  const [nid, setNid] = useState(6);
  const [sel, setSel] = useState(new Set());
  const [nHoles, setNHoles] = useState(torneoConfig?.nHoles || 9);
  const [campo, setCampo] = useState(torneoConfig?.campo || "huerta");
  const [apuesta, setApuesta] = useState(torneoConfig?.apuesta || DEFAULT_APUESTA);
  const [marcaVal, setMarcaVal] = useState(torneoConfig?.marcaVal || DEFAULT_MARCA_VAL);
  const [tarjetaVal, setTarjetaVal] = useState(torneoConfig?.tarjetaVal || DEFAULT_TARJETA_VAL);
  const [playerOpts, setPlayerOpts] = useState({});
  const [newName, setNewName] = useState("");
  const [newHC, setNewHC] = useState("");
  const [editingHC, setEditingHC] = useState(null);
  const [confirmDelete, setConfirmDelete] = useState(null);
  // ── Fase 2: Panel de NIPs ──────────────────────────────────────────────────
  const [nipPanelPlayerId, setNipPanelPlayerId] = useState(null); // id del jugador editando NIP
  const [nipInput, setNipInput] = useState("");
  const [nipConfirm, setNipConfirm] = useState("");
  const [nipSaving, setNipSaving] = useState(false);
  const [nipMsg, setNipMsg] = useState(null); // { ok: bool, text: string }
  const [players, setPlayers] = useState([]);
  const [scores, setScores] = useState([]);
  const [marcas, setMarcas] = useState([]);
  const [tarjetas, setTarjetas] = useState(emptyTarjetas());
  const [dobleparEmpate, setDobleparEmpate] = useState(null);
  const [hole, setHole] = useState(0);
  const [pars, setPars] = useState([]);
  const [results, setResults] = useState(null);
  const [tab, setTab] = useState("score");
  const [showTabla, setShowTabla] = useState(false);
  const [rondaId, setRondaId] = useState(null);
  const [shareMsg, setShareMsg] = useState("");
  const [abandonoModal, setAbandonoModal] = useState(null);
  const [agregarModal, setAgregarModal] = useState(false);
  const getCastigos = () => { try { const s = localStorage.getItem("h19-castigos"); return s ? JSON.parse(s) : []; } catch(e) { return []; } };
  const saveCastigos = (arr) => { try { localStorage.setItem("h19-castigos", JSON.stringify(arr)); sessionStorage.setItem("h19-castigos", JSON.stringify(arr)); window._h19castigos = arr; } catch(e) {} };
  const [castigos, setCastigosState] = useState(getCastigos);
  const setCastigos = (arr) => { saveCastigos(arr); setCastigosState(arr); };
  const [jugadoresPinOk, setJugadoresPinOk] = useState(!torneoConfig);
  const [jugadoresPinInput, setJugadoresPinInput] = useState("");
  const [jugadoresPinError, setJugadoresPinError] = useState(false);
  const [abandonandoIdx, setAbandonandoIdx] = useState(null);
  const [agregandoJugador, setAgregandoJugador] = useState(false);
  const [totalJugadoresTorneoAdmin, setTotalJugadoresTorneoAdmin] = useState(0);
  // ── Filtro por grupo en pantalla sel ──────────────────────────────────────
  const [gruposAdmin, setGruposAdmin] = useState([]);
  const [grupoFiltroAdmin, setGrupoFiltroAdmin] = useState(null); // { _key, nombre, miembros }

  // Cargar grupos del club para filtro en sel
  useEffect(() => {
    const unsub = onValue(clubRef("grupos"), snap => {
      if (!snap.exists()) { setGruposAdmin([]); return; }
      const data = snap.val();
      const lista = Object.entries(data).map(([k, g]) => ({ _key: k, nombre: g.nombre || k, miembros: g.miembros || {} }))
        .filter(g => Object.keys(g.miembros).length > 0)
        .sort((a, b) => a.nombre.localeCompare(b.nombre));
      setGruposAdmin(lista);
    });
    return () => unsub();
  }, []);

  // En modo torneo, obtener total de jugadores de todos los grupos automáticamente
  useEffect(() => {
    if (!torneoConfig?.torneoId) return;
    const r = ref(db, `torneos/${torneoConfig.torneoId}/grupos`);
    get(r).then(snap => {
      if (!snap.exists()) return;
      const grupos = snap.val();
      let total = 0;
      Object.values(grupos).forEach(g => {
        if (g.players) total += Array.isArray(g.players) ? g.players.length : Object.keys(g.players).length;
      });
      if (total > 0) setTotalJugadoresTorneoAdmin(total);
    }).catch(() => {});
  }, [torneoConfig?.torneoId]);

  // Escribe SOLO el campo players en Firebase (para que opts/sustituciones no sean pisados por el siguiente save de scores)
  const syncPlayersOnly = (newPlayers) => {
    if (!torneoConfig?.torneoId || !torneoConfig?.grupoId) return;
    try {
      set(ref(db, `torneos/${torneoConfig.torneoId}/grupos/${torneoConfig.grupoId}/players`), newPlayers);
    } catch(e) {}
  };

  const handleEliminarJugador = (pi, conCastigo) => {
    const totalJ = (torneoConfig && totalJugadoresTorneoAdmin > 0) ? totalJugadoresTorneoAdmin : players.length;
    const restantesPago = totalJ - 1;
    const nuevoCastigos = [...castigos, {
      name: players[pi].name,
      conCastigo,
      scorePago: conCastigo ? apuesta : 0,
      tarjetaPago: conCastigo ? tarjetaVal * restantesPago : 0,
      totalJugadores: totalJ,
    }];
    setCastigos(nuevoCastigos);
    // Guardar en TODOS los lugares posibles
    try { localStorage.setItem("h19-castigos", JSON.stringify(nuevoCastigos)); } catch(e) {}
    try { sessionStorage.setItem("h19-castigos", JSON.stringify(nuevoCastigos)); } catch(e) {}
    window._h19castigos = nuevoCastigos;
    const newPlayers = players.filter((_,i) => i !== pi);
    const newScores = scores.filter((_,i) => i !== pi);
    const newMarcas = marcas.map(m => {
      if (!m) return m;
      const multi = Array.isArray(m.multi) ? m.multi : Object.values(m.multi||{});
      return { ...m, multi: multi.filter((_,i)=>i!==pi), oyes:m.oyes===pi?null:(m.oyes>pi?m.oyes-1:m.oyes), regulation:m.regulation===pi?null:(m.regulation>pi?m.regulation-1:m.regulation) };
    });
    setPlayers(newPlayers); setScores(newScores); setMarcas(newMarcas);
    syncPlayersOnly(newPlayers); // write atómico solo a players
    updateGame({ players:newPlayers, pars, scores:newScores, marcas:newMarcas, tarjetas, hole, campo, status:"en_juego", rondaId, grupoNombre, abandonos:nuevoCastigos });
    setAbandonandoIdx(null);
  };

  // Escribe SOLO el campo players en Firebase (para que opts/sustituciones no sean pisados por el siguiente save de scores)
  const handleToggleOpts = (pi, newOpts) => {
    const newPlayers = players.map((pl, i) => i === pi ? { ...pl, opts: newOpts } : pl);
    setPlayers(newPlayers);
    syncPlayersOnly(newPlayers); // write atómico solo a players para que no sea pisado
    updateGame({ players:newPlayers, pars, scores, marcas, tarjetas, hole, campo, status:"en_juego", rondaId, grupoNombre, abandonos:castigos });
  };

  const handleAgregarJugador = (p) => {
    const newPlayer = { ...p, opts:{score:true,marcas:true,tarjetas:true} };
    const newPlayers = [...players, newPlayer];
    const newScores = [...scores, Array(nHoles).fill(null)];
    const newMarcas = marcas.map(m => { if (!m) return m; const multi=Array.isArray(m.multi)?m.multi:Object.values(m.multi||{}); return {...m,multi:[...multi,Object.fromEntries(MARCAS_MULTI.map(mk=>[mk.key,false]))]}; });
    setPlayers(newPlayers); setScores(newScores); setMarcas(newMarcas);
    syncPlayersOnly(newPlayers); // write atómico solo a players
    updateGame({ players:newPlayers, pars, scores:newScores, marcas:newMarcas, tarjetas, hole, campo, status:"en_juego", rondaId, grupoNombre });
    setAgregandoJugador(false);
  };
  const [distGreen, setDistGreen] = useState(null);
  const [gpsError, setGpsError] = useState("");
  const [gpsLoading, setGpsLoading] = useState(false);
  const [savedRonda, setSavedRonda] = useState(null);
  const [nombreRonda, setNombreRonda] = useState("");
  const [ventajaMarcasLocal, setVentajaMarcasLocal] = useState(false);
  const [historial, setHistorial] = useState([]);
  const [historialTorneos, setHistorialTorneos] = useState([]);
  const [expandedHist, setExpandedHist] = useState(null);
  const [expandedTorneoHist, setExpandedTorneoHist] = useState(null);
  const [confirmDeleteTorneo, setConfirmDeleteTorneo] = useState(null); // torneoId a eliminar
  const [expandedGrupoHist, setExpandedGrupoHist] = useState(null);   // grupoId
  const [histTab, setHistTab] = useState("rondas");
  const [confirmDeleteHist, setConfirmDeleteHist] = useState(null);
  const [confirmReaplicarHC, setConfirmReaplicarHC] = useState(null); // id de ronda

  // Load historial from Firebase — Fase 3: lee de clubes/club_h19/historial
  useEffect(() => {
    const unsub = onValue(clubRef("historial"), snap => {
      if (snap.exists()) {
        const data = snap.val();
        const lista = Object.entries(data).map(([id, r]) => ({id, ...r}))
          .sort((a,b) => (b.fechaTs||0) - (a.fechaTs||0));
        setHistorial(lista);
      }
    });
    return () => unsub();
  }, []);

  // Load historial de torneos from Firebase — Fase 3: lee de clubes/club_h19/torneos
  useEffect(() => {
    const unsub = onValue(clubRef("torneos"), snap => {
      if (snap.exists()) {
        const data = snap.val();
        const lista = Object.entries(data)
          .filter(([,t]) => t.status === "finalizado")
          .map(([id, t]) => ({ id, ...t }))
          .sort((a,b) => (b.createdAt||0) - (a.createdAt||0));
        setHistorialTorneos(lista);
      }
    });
    return () => unsub();
  }, []);

  // Load directory from Firebase — Fase 3: lee de clubes/club_h19/directorio
  useEffect(() => {
    const unsub = onValue(clubRef("directorio"), snap => {
      if (snap.exists()) {
        const data = snap.val();
        setDir(data.players || []);
        setNid(data.nextId || 6);
      } else {
        const defaultDir = { nextId:6, players:[
          {id:1,name:"Beto",hc:0},{id:2,name:"Arturo G",hc:4},
          {id:3,name:"Enrique",hc:2},{id:4,name:"Miguel",hc:3},{id:5,name:"Toño",hc:1}
        ]};
        set(clubRef("directorio"), defaultDir);
        set(ref(db, "directorio"), defaultDir);  // dual-write
      }
    });
    return () => unsub();
  }, []);

  // ── Sincronizar players del grupo desde Firebase (torneo) ──
  // Cuando el admin cambia opts, sustituye o da de baja un jugador desde otro dispositivo,
  // el anotador debe actualizar su estado local para no pisar esos cambios en el siguiente save.
  const [lastFirebasePlayers, setLastFirebasePlayers] = useState(null);
  useEffect(() => {
    if (!torneoConfig?.torneoId || !torneoConfig?.grupoId) return;
    const playersRef = ref(db, `torneos/${torneoConfig.torneoId}/grupos/${torneoConfig.grupoId}/players`);
    const unsub = onValue(playersRef, snap => {
      if (!snap.exists()) return;
      const fbPlayers = snap.val();
      const fbArr = Array.isArray(fbPlayers) ? fbPlayers : Object.values(fbPlayers);
      // Solo actualizar si realmente hay un cambio (comparar por JSON)
      setLastFirebasePlayers(prev => {
        const prevStr = JSON.stringify(prev);
        const newStr = JSON.stringify(fbArr);
        if (prevStr === newStr) return prev; // sin cambio
        // Actualizar players en estado local del anotador
        setPlayers(localPlayers => {
          // Solo aplicar si el count coincide (evitar conflicto durante agregar/quitar)
          if (localPlayers.length === fbArr.length) {
            // Fusionar: preservar scores/marcas indices, actualizar name/hc/opts desde Firebase
            return localPlayers.map((lp, i) => ({
              ...lp,
              name: fbArr[i]?.name ?? lp.name,
              hc: fbArr[i]?.hc ?? lp.hc,
              opts: fbArr[i]?.opts ?? lp.opts,
            }));
          }
          return localPlayers;
        });
        return fbArr;
      });
    });
    return () => unsub();
  }, [torneoConfig?.torneoId, torneoConfig?.grupoId]);

  // Cargar HI WHS para todos los jugadores
  const [whsHIMap, setWhsHIMap] = useState({});
  const [ricMapAdmin, setRicMapAdmin] = useState({}); // { [jugadorId]: ricNormalizado }
  useEffect(() => {
    Promise.all([get(clubRef("historial")), get(clubRef("torneos"))]).then(([snap, tornSnap]) => {
      if (!snap.exists()) return;
      const rondas = Object.values(snap.val());
      const torneos = tornSnap.exists()
        ? Object.entries(tornSnap.val()).filter(([,v]) => v.status==="finalizado").map(([k,v]) => ({ ...v, id:k }))
        : [];

      // WHC map
      const nombres = [...new Set(rondas.flatMap(r => r.playerNames || []))];
      const hiMap = {};
      nombres.forEach(nombre => {
        try {
          const result = whs_resumenJugador(nombre, rondas);
          hiMap[nombre] = {
            hi: result.currentHI, lowHI: result.lowHI,
            hiEstablecido: result.hiEstablecido, totalHoyos: result.totalHoyosAcumulados,
          };
        } catch(e) {
          hiMap[nombre] = { hi: null, lowHI: null, hiEstablecido: false, totalHoyos: 0 };
        }
      });
      setWhsHIMap(hiMap);

      // RIC map — calcular para todos los jugadores del directorio (usar `dir` si ya cargó)
      // Lo calculamos de forma diferida cuando tengamos `dir` disponible (re-ejecuta cuando dir cambie)
    }).catch(() => {});
  }, []);

  // Calcular RIC admin cuando tengamos dir + historial
  useEffect(() => {
    if (dir.length === 0) return;
    Promise.all([get(clubRef("historial")), get(clubRef("torneos"))]).then(([snap, tornSnap]) => {
      const rondas = snap.exists() ? Object.values(snap.val()) : [];
      const torneos = tornSnap.exists()
        ? Object.entries(tornSnap.val()).filter(([,v]) => v.status==="finalizado").map(([k,v]) => ({ ...v, id:k }))
        : [];
      try {
        const crudos = dir.map(j => calcRIC(j, rondas, torneos, dir));
        const normalizados = normalizarRICs(crudos);
        const mapa = {};
        normalizados.forEach(r => { mapa[r.jugadorId] = r; });
        setRicMapAdmin(mapa);
      } catch(e) {}
    }).catch(() => {});
  }, [dir]);

  // Check localStorage for saved ronda
  useEffect(() => {
    try {
      const saved = localStorage.getItem("h19-ronda-activa");
      if (saved) {
        const data = JSON.parse(saved);
        if (data.savedAt && Date.now() - data.savedAt < 24*60*60*1000) setSavedRonda(data);
      }
    } catch(e) {}
  }, []);

  const saveDir = (newPlayers, newNidVal) => {
    const data = { players:newPlayers, nextId:newNidVal||nid };
    // Fase 3: escritura principal en club + dual-write a raíz para compatibilidad
    set(clubRef("directorio"), data);
    set(ref(db, "directorio"), data);  // dual-write — se puede remover en Fase 4
  };

  // ── Fase 2: Guardar NIP hasheado para un jugador ────────────────────────────
  const handleAsignarNIP = async (playerId) => {
    if (nipInput.length < 4) { setNipMsg({ ok:false, text:"El NIP debe tener al menos 4 dígitos" }); return; }
    if (nipInput !== nipConfirm) { setNipMsg({ ok:false, text:"Los NIPs no coinciden" }); return; }
    setNipSaving(true); setNipMsg(null);
    try {
      const hash = await hashNIP(nipInput, CLUB_H19_ID, playerId);
      // Actualizar en el directorio raíz (compatibilidad actual)
      const updated = dir.map(p => p.id === playerId ? { ...p, nipHash: hash, role: p.role || "jugador" } : p);
      saveDir(updated);
      // También en el nodo del club (Fase 2+)
      const clubPlayerRef = ref(db, `clubes/${CLUB_H19_ID}/directorio/jugadores/${playerId}`);
      const snap = await get(clubPlayerRef);
      const existing = snap.exists() ? snap.val() : {};
      await set(clubPlayerRef, { ...existing, id:playerId, nipHash:hash, role:existing.role||"jugador" });
      setNipMsg({ ok:true, text:"NIP guardado ✓" });
      setNipInput(""); setNipConfirm("");
      setTimeout(() => { setNipPanelPlayerId(null); setNipMsg(null); }, 1500);
    } catch(e) {
      setNipMsg({ ok:false, text:"Error al guardar el NIP" });
    }
    setNipSaving(false);
  };

  const saveToLocal = (state) => {
    try { localStorage.setItem("h19-ronda-activa", JSON.stringify({ ...state, savedAt:Date.now() })); } catch(e) {}
  };

  const grupoId = torneoConfig?.grupoId || rondaId;

  const syncFirebase = (state) => {
    try {
      // En modo torneo, el grupoId es el identificador primario
      if (torneoConfig && torneoConfig.torneoId) {
        const gid = torneoConfig.grupoId;
        if (!gid) return;
        set(ref(db, `torneos/${torneoConfig.torneoId}/grupos/${gid}`), {
          nombre: state.grupoNombre || torneoConfig.grupoNombre || grupoNombre || `Grupo`,
          players: state.players,
          scores: state.scores,
          marcas: state.marcas,
          tarjetas: state.tarjetas,
          hole: state.hole,
          status: state.status,
          abandonos: state.abandonos || [],
          updatedAt: Date.now(),
        });
      }
      // También guardar en rondas si tenemos rondaId
      if (rondaId) {
        set(ref(db, `rondas/${rondaId}`), { ...state, updatedAt:Date.now() });
      }
    } catch(e) {}
  };

  const updateGame = (state) => { saveToLocal(state); syncFirebase(state); };
  const getState = () => ({ players, pars, scores, marcas, tarjetas, hole, campo, status:"en_juego", rondaId, apuesta, marcaVal, tarjetaVal, grupoNombre, abandonos:castigos });

  const resumeRonda = () => {
    if (!savedRonda) return;
    setPlayers(savedRonda.players||[]); setScores(savedRonda.scores||[]);
    setMarcas(savedRonda.marcas||[]); setTarjetas(normalizeTarjetas(savedRonda.tarjetas));
    setHole(savedRonda.hole||0); setPars(savedRonda.pars||[]);
    setCampo(savedRonda.campo||"huerta"); setRondaId(savedRonda.rondaId||null);
    setCastigos(savedRonda.abandonos||[]);
    setTab("score"); setScreen("score"); setSavedRonda(null);
  };

  const toggleSel = (id) => { const s = new Set(sel); s.has(id) ? s.delete(id) : s.add(id); setSel(s); };

  const addPlayer = () => {
    const name = newName.trim(); if (!name) return;
    const hc = Math.max(0, parseInt(newHC)||0);
    const newPlayers = [...dir, {id:nid, name, hc}];
    saveDir(newPlayers, nid+1); setNid(nid+1); setNewName(""); setNewHC("");
  };

  const removePlayer = (id) => { saveDir(dir.filter(p=>p.id!==id)); const s=new Set(sel); s.delete(id); setSel(s); };

  const startGame = () => {
    if (sel.size < 2) return;
    const ps = dir.filter(p => sel.has(p.id)).map(p => ({
      ...p,
      opts: playerOpts[p.id] || {score:true, marcas:true, tarjetas:true},
      ...(ventajaMarcasLocal ? { marcasVentaja: marcasVentajaPorHC(nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0)) } : {}),
    }));
    const basePares = CAMPOS[campo].pares || Array(18).fill(4);
    const p = basePares.slice(0, nHoles);
    const initScores = ps.map(() => Array(nHoles).fill(null));
    const initMarcas = Array(nHoles).fill(null).map(() => emptyMarca(ps.length));
    const initTarjetas = emptyTarjetas();
    const rid = Math.random().toString(36).substring(2,8).toUpperCase();
    const gid = torneoConfig?.grupoId || rid; // usar grupoId del torneo si existe
    setRondaId(rid); setPlayers(ps); setPars(p);
    setScores(initScores); setMarcas(initMarcas); setTarjetas(initTarjetas);
    setCastigos([]); try{localStorage.removeItem("h19-castigos");}catch(e){} setHole(0); setTab("score"); setResults(null);
    const state = { players:ps, pars:p, scores:initScores, marcas:initMarcas, tarjetas:initTarjetas, hole:0, campo, status:"en_juego", rondaId:rid, grupoNombre };
    saveToLocal(state);
    try { set(ref(db, `rondas/${rid}`), { ...state, createdAt:Date.now(), updatedAt:Date.now() }); } catch(e) {}
    // Si estamos en modo torneo, registrar el grupo con el grupoId del torneo
    if (torneoConfig) {
      try { set(ref(db, `torneos/${torneoConfig.torneoId}/grupos/${gid}`), {
        nombre: grupoNombre || torneoConfig.grupoNombre, players:ps, scores:initScores, marcas:initMarcas, tarjetas:initTarjetas, hole:0, status:"en_juego", updatedAt:Date.now()
      }); } catch(e) {}
    }
    setScreen("score");
  };

  const commitHole = (sc, h) => sc.map(row => row.map((v,j) => j===h && v===null ? pars[j] : v));

  const changeScore = (pi, d) => {
    const newScores = scores.map((row, i) => {
      if (i !== pi) return row;
      return row.map((v, j) => { if (j !== hole) return v; return Math.max(1, (v===null?pars[j]:v)+d); });
    });
    const s = newScores[pi][hole], p = pars[hole];
    const newMarcas = marcas.map((m, h) => {
      if (h !== hole) return m;
      const diff = s-p, bogey = diff>=1;
      return { ...m, multi:m.multi.map((row, i) => {
        if (i !== pi) return row;
        let nr = {...row};
        if (p===3) { nr.holeinone=s===1; nr.eagle=false; nr.birdie=s===2; }
        else if (p===4) { nr.holeinone=false; nr.eagle=s===2; nr.birdie=s===3; }
        else if (p===5) { nr.holeinone=false; nr.eagle=s===3; nr.birdie=s===4; }
        if (bogey) { nr.sandy=false; nr.holeout=false; }
        return nr;
      })};
    });
    const newTarjetas = {...tarjetas};
    const limit = p===3?6:p===4?8:p===5?10:999;

    // Peor score en el hoyo: buscar todos los jugadores que hicieron doble par o peor en el hoyo actual
    const peoresEnHoyo = newScores.map((row, i) => {
      if (players[i]?.opts?.tarjetas === false) return null;
      const sc = row[hole];
      if (sc === null || sc === undefined) return null;
      return sc >= limit ? sc : null;
    });
    const candidatos = peoresEnHoyo.map((sc, i) => sc !== null ? i : -1).filter(i => i >= 0);

    if (candidatos.length === 0) {
      if (newTarjetas["doblepar_hole"] === hole) {
        newTarjetas["doblepar"] = null;
        newTarjetas["doblepar_hole"] = null;
      }
      setDobleparEmpate(null);
    } else {
      // Encontrar el PEOR score entre los candidatos
      const peorScore = Math.max(...candidatos.map(i => newScores[i][hole]));
      const peoresIdx = candidatos.filter(i => newScores[i][hole] === peorScore);

      if (peoresIdx.length === 1) {
        // Solo uno con el peor score — asignar automáticamente
        newTarjetas["doblepar"] = peoresIdx[0];
        newTarjetas["doblepar_hole"] = hole;
        setDobleparEmpate(null);
      } else {
        // Empate real en el peor score — mostrar selector
        setDobleparEmpate({ hoyo: hole, candidatos: peoresIdx });
        newTarjetas["doblepar_hole"] = hole;
      }
    }

    // Peor Score: asignar al jugador con peor neto acumulado hasta ahora
    const netosActuales = players.map((p, i) => {
      if (p.opts?.tarjetas === false) return null;
      const jugados = newScores[i].filter(v => v !== null && v !== undefined);
      if (jugados.length === 0) return null;
      const hcEfTab = nHoles <= 9 ? Math.ceil(p.hc/2) : p.hc; return jugados.reduce((a,b)=>a+b,0) - hcEfTab;
    });
    const validNetos = netosActuales.filter(n => n !== null);
    if (validNetos.length > 0) {
      const peorNeto = Math.max(...validNetos);
      const peores = netosActuales.map((n,i) => n === peorNeto ? i : -1).filter(i => i >= 0);
      newTarjetas["peorscore"] = peores.length === 1 ? peores[0] : peores;
    }
    setScores(newScores); setMarcas(newMarcas); setTarjetas(newTarjetas);
    updateGame({ ...getState(), scores:newScores, marcas:newMarcas, tarjetas:newTarjetas });
  };

  const toggleMultiMarca = (pi, key) => {
    const newMarcas = marcas.map((m, h) => {
      if (h !== hole) return m;
      return { ...m, multi:m.multi.map((row,i) => i===pi ? {...row,[key]:!row[key]} : row) };
    });
    setMarcas(newMarcas); updateGame({ ...getState(), marcas:newMarcas });
  };

  const setExclusive = (field, pi) => {
    const newMarcas = marcas.map((m, h) => { if (h!==hole) return m; return { ...m, [field]:m[field]===pi?null:pi }; });
    setMarcas(newMarcas); updateGame({ ...getState(), marcas:newMarcas });
  };

  const assignTarjeta = (tkey, pi) => {
    const newTarjetas = { ...tarjetas, [tkey]:tarjetas[tkey]===pi?null:pi };
    // Guardar en qué hoyo se asignó el threeput (Culebra) para bloquear Sandy en ese hoyo
    if (tkey==="threeput") {
      const quitando = tarjetas["threeput"] === pi;
      newTarjetas["threeput_hole"] = quitando ? null : hole;
    }
    // Guardar en qué hoyo se asignó la anaconda
    if (tkey==="anaconda") {
      const quitando = tarjetas["anaconda"] === pi;
      newTarjetas["anaconda_hole"] = quitando ? null : hole;
    }
    let newMarcas = marcas;
    if (tkey==="threeput" && tarjetas["threeput"]!==pi) {
      newMarcas = marcas.map((m,h) => { if (h!==hole) return m; return { ...m, multi:m.multi.map((row,i)=>i===pi?{...row,sandy:false}:row) }; });
      setMarcas(newMarcas);
    }
    setTarjetas(newTarjetas); updateGame({ ...getState(), tarjetas:newTarjetas, marcas:newMarcas });
  };

  // Registrar agua — lógica papa caliente + AQUAMAN consecutivo
  // WATER: siempre al último que cayó al agua (se pasa como papa caliente)
  // AQUAMAN: cuando el mismo jugador que YA tenía WATER vuelve a caer al agua
  //          (dos caídas consecutivas sin que nadie más caiga entre medio)
  const registrarAgua = (pi) => {
    const anteriorWater = tarjetas.water; // quién tenía WATER antes de este tiro
    const newTarjetas = { ...tarjetas, water: pi };
    // AQUAMAN: este jugador tenía WATER y volvió a caer → consecutivo
    if (anteriorWater === pi) {
      newTarjetas["sapo"] = pi;
    }
    setTarjetas(newTarjetas); updateGame({ ...getState(), tarjetas:newTarjetas });
  };

  const quitarUltimaAgua = () => {
    // Deshace el último registro de agua (quita WATER y, si había AQUAMAN recién asignado, también lo quita)
    const newTarjetas = { ...tarjetas, water: null };
    // Si el que tenía AQUAMAN es el mismo que tenía WATER, probablemente fue asignado ahora — quitar
    if (tarjetas["sapo"] === tarjetas.water) { newTarjetas["sapo"] = null; }
    setTarjetas(newTarjetas); updateGame({ ...getState(), tarjetas:newTarjetas });
  };

  const nextHole = () => {
    const sc = commitHole(scores, hole); setScores(sc);
    // Con hoyo de salida: el último hoyo es (hoyoSalida-1 + nHoles-1) % totalHoyos
    const hoyoIni = torneoConfig?.hoyoSalida ? torneoConfig.hoyoSalida - 1 : 0;
    const totalH = pars.length || nHoles;
    const hoyoFin = (hoyoIni + nHoles - 1) % totalH;
    const nh = hole !== hoyoFin ? (hole + 1) % totalH : hole;
    setHole(nh); setTab("score"); updateGame({ ...getState(), scores:sc, hole:nh });
  };

  const prevHole = () => {
    const hoyoIni = torneoConfig?.hoyoSalida ? torneoConfig.hoyoSalida - 1 : 0;
    if (hole !== hoyoIni) {
      const totalH = pars.length || nHoles;
      const ph = (hole - 1 + totalH) % totalH;
      setHole(ph); setTab("score");
    }
  };

  const [distWaypoint, setDistWaypoint] = useState(null);

  const medirDistancia = () => {
    const green = getGreenCoord(campo, hole);
    if (!green) { setGpsError("Este campo no tiene GPS configurado para este hoyo"); return; }
    if (!navigator.geolocation) { setGpsError("Tu navegador no soporta GPS"); return; }
    setGpsLoading(true); setGpsError(""); setDistGreen(null); setDistWaypoint(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const yd = distanciaYardas(pos.coords.latitude, pos.coords.longitude, green.lat, green.lng);
        setDistGreen(yd);
        const wp = getWaypoint(campo, hole);
        if (wp) {
          const ydw = distanciaYardas(pos.coords.latitude, pos.coords.longitude, wp.lat, wp.lng);
          setDistWaypoint({ label:wp.label, yards:ydw });
        }
        setGpsLoading(false);
      },
      (err) => {
        setGpsError(err.code === 1 ? "Activa el permiso de ubicación para usar el GPS" : "No se pudo obtener tu ubicación");
        setGpsLoading(false);
      },
      { enableHighAccuracy:true, timeout:10000, maximumAge:5000 }
    );
  };

  // Reinicia la distancia al cambiar de hoyo
  useEffect(() => { setDistGreen(null); setDistWaypoint(null); setGpsError(""); setDobleparEmpate(null); }, [hole]);


  const finish = () => {
    try { localStorage.removeItem("h19-ronda-activa"); } catch(e) {}
    // Bloquear código del grupo para evitar reingreso
    if (torneoConfig?.grupoId) {
      try { set(ref(db, `codigosGrupo/${torneoConfig.grupoId}/status`), "finalizado"); } catch(e) {}
    }
    const fecha = new Date();
    const fechaStr = `${fecha.getDate().toString().padStart(2,'0')}/${(fecha.getMonth()+1).toString().padStart(2,'0')}`;
    const autoNombre = nombreRonda.trim() || `Ronda ${fechaStr}`;
    const sc = commitHole(scores, hole); setScores(sc);
    const fullScores = sc.map(row => row.map((v,j) => v===null?pars[j]:v));
    const rawScores = sc;
    const castigosFinales = getCastigos();
    const extraPotAbandonos = castigosFinales.filter(c=>c.conCastigo).reduce((a,c)=>a+c.scorePago,0);
    const r = calcMoney(players, fullScores, apuesta, extraPotAbandonos, nHoles);
    // CRÍTICO: remapear índices si (del array completo) al subconjunto filtrado por score
    const conScoreIdxLocal = players.map((p,i) => (p.opts ? p.opts.score !== false : true) ? i : -1).filter(i=>i>=0);
    const playsScoreCount = conScoreIdxLocal.length;
    const remapSiLocal = (siArr) => siArr.map(origIdx => conScoreIdxLocal.indexOf(origIdx)).filter(i=>i>=0);
    const siParaHC = (playsScoreCount >= 10 && r.fi.length === 1) ? remapSiLocal(r.si) : [];
    // Solo calcular HC para jugadores que apuestan (score !== false)
    const playersParaHC = players.filter(p => p.opts?.score !== false);
    const scoresParaHC = fullScores.filter((_, i) => players[i].opts?.score !== false);
    const hc = calcHC(playersParaHC, scoresParaHC, siParaHC, nHoles);
    const marcasRecFin = reconciliarMarcasBirdieEagle(marcas||[], fullScores, pars);
    const marcasMoney = calcMarcasMoney(players, marcasRecFin, marcaVal);
    const marcasPtsRaw = calcMarcasPts(players, marcasRecFin);
    const marcasPts = players.map((p,i) => (p.opts?.marcas === false) ? 0 : marcasPtsRaw[i]);
    // Recalcular peorscore con scores COMPLETOS (total tiros - HC)
    const netosFinales = players.map((p,i) => {
      if (p.opts?.score === false || p.opts?.tarjetas === false) return null;
      const hcEfFin = nHoles <= 9 ? Math.ceil(p.hc/2) : p.hc;
      return fullScores[i].reduce((a,b)=>a+b,0) - hcEfFin;
    });
    const validNetosFinales = netosFinales.filter(n => n !== null);
    const tarjetasFinales = { ...tarjetas };
    if (validNetosFinales.length > 0) {
      const peorNetoFinal = Math.max(...validNetosFinales);
      const peoresFinal = netosFinales.map((n,i) => n === peorNetoFinal ? i : -1).filter(i => i >= 0);
      tarjetasFinales.peorscore = peoresFinal.length === 1 ? peoresFinal[0] : peoresFinal;
    }
    // anaconda se asignó manualmente durante la ronda (igual que threeput/Culebra), se conserva
    setTarjetas(tarjetasFinales);
    const tarjetasMoney = calcTarjetasMoney(players, tarjetasFinales, tarjetaVal);
    const tarjetasCount = players.map((p,i) => {
      if (p.opts?.tarjetas === false) return 0;
      let c = 0;
      TARJETAS.forEach(t => {
        const owner = tarjetasFinales[t.key];
        if (Array.isArray(owner)) { if (owner.includes(i)) c += 1/owner.length; }
        else if (owner === i) c += 1;
      });
      return Math.round(c * 10) / 10;
    });
    const resultData = { ...r, hcUpdates:hc, marcasMoney, marcasPts, tarjetasMoney, tarjetasCount, fullScores, rawScores, castigos:castigosFinales };
    setResults(resultData);
    window._h19castigos = castigosFinales;
    const finalState = { ...getState(), scores:sc, tarjetas:tarjetasFinales, status:"finalizada", abandonos:castigosFinales };
    updateGame(finalState);
    // Si estamos en modo torneo, guardar resultados finales del grupo explícitamente
    if (torneoConfig?.torneoId) {
      const gid = torneoConfig.grupoId || rondaId;
      try {
        set(ref(db, `torneos/${torneoConfig.torneoId}/grupos/${gid}`), {
          nombre: grupoNombre || torneoConfig.grupoNombre || "Grupo",
          players, scores: sc, marcas, tarjetas,
          hole, status: "finalizada", updatedAt: Date.now(),
          abandonos: castigosFinales,
          resultados: {
            ganador: r.fi.length > 0 ? r.fi.map(i=>players[i].name).join(" · ") : "—",
            netGanador: r.fi.length > 0 ? (r.nets[r.fi[0]] ?? null) : null,
          }
        });
      } catch(e) {}
    }
    // Guardar en historial
    try {
      const noApostaIdx = new Set(players.map((p,i)=>p.opts?.score===false?i:-1).filter(i=>i>=0));
      const jugadoresDetalle = players.map((p, i) => ({
        name: p.name,
        hc: p.hc ?? 0,
        bruto: fullScores[i].reduce((a,b)=>a+(b||0),0),
        neto: noApostaIdx.has(i) ? null : (r.nets[i] ?? null),
        scoreMoney: noApostaIdx.has(i) ? 0 : (r.money[i] ?? 0),
        marcasMoney: marcasMoney[i] ?? 0,
        marcasPts: marcasPts[i] ?? 0,
        tarjetasMoney: tarjetasMoney[i] ?? 0,
        tarjetasCount: tarjetasCount[i] ?? 0,
        total: (noApostaIdx.has(i) ? 0 : (r.money[i] ?? 0)) + (marcasMoney[i] ?? 0) + (tarjetasMoney[i] ?? 0),
      }));
      const histData = {
        nombre: autoNombre,
        campo, nHoles, fechaTs: Date.now(),
        fecha: fechaStr,
        ganador: r.fi.length > 0 ? r.fi.map(i=>players[i].name).join(" · ") : "—",
        netGanador: r.fi.length > 0 ? (r.nets[r.fi[0]] ?? null) : null,
        rondaId,
        apuesta, marcaVal, tarjetaVal,
        jugadores: jugadoresDetalle,
        abandonos: castigosFinales,
        hcUpdates: hc.map(u => ({ id:u.id, name:u.name, before:u.before, delta:u.delta, after:u.after })),
        // Tarjeta completa hoyo por hoyo
        pars,
        playerNames: players.map(p=>p.name),
        playerIds: players.map(p=>p.id ?? p.name),
        playerOptsArr: players.map(p=>p.opts || {score:true,marcas:true,tarjetas:true}),
        scoresPorHoyo: fullScores,
        marcas,
        tarjetas,
      };
      // Firebase rechaza undefined — limpiar recursivamente
      const cleanObj = (obj) => {
        if (Array.isArray(obj)) return obj.map(cleanObj);
        if (obj !== null && typeof obj === 'object') {
          const out = {};
          Object.entries(obj).forEach(([k,v]) => { if (v !== undefined) out[k] = cleanObj(v); });
          return out;
        }
        return (obj !== undefined && !Number.isNaN(obj)) ? obj : null;
      };
      // Fase 3: escribir historial en club (primario) + raíz (dual-write)
      const cleanHistData = cleanObj(histData);
      set(clubRef(`historial/${rondaId}`), cleanHistData)
        .catch(err => alert("Error guardando historial: " + err.message));
      set(ref(db, `historial/${rondaId}`), cleanHistData).catch(() => {});  // dual-write
      // Fase 4: HC se aplica solo si el usuario confirma en pantalla de resultados (ver confirmHC)
      // Si estamos en modo torneo, también guardar en torneos
      if (torneoConfig) {
        const torneoHistKey = `${torneoConfig.torneoId}_${torneoConfig.grupoId}`;
        const cleanTorneoData = cleanObj({
          ...histData,
          torneoId: torneoConfig.torneoId,
          torneoNombre: torneoConfig.nombre,
          grupoId: torneoConfig.grupoId,
          grupoNombre: grupoNombre || torneoConfig.grupoNombre,
        });
        set(clubRef(`historialTorneos/${torneoHistKey}`), cleanTorneoData).catch(() => {});
        set(ref(db, `historialTorneos/${torneoHistKey}`), cleanTorneoData).catch(() => {});  // dual-write
      }
    } catch(e) { alert("Error en bloque historial: " + e.message); }
    setScreen("res");
  };

  const confirmHC = (guardar = true) => {
    if (guardar && results?.hcUpdates) {
      try {
        const hcConCambio = results.hcUpdates.filter(u => u.delta !== 0);
        if (hcConCambio.length > 0) {
          const dirActualizado = dir.map(p => {
            const upd = hcConCambio.find(u => u.id === p.id);
            return upd ? { ...p, hc: upd.after } : p;
          });
          saveDir(dirActualizado);
        }
      } catch(e) {}
    }
    setSel(new Set()); setScreen("sel");
  };

  const shareRonda = () => {
    const esTorneo = torneoConfig && torneoConfig.torneoId;
    const url = esTorneo
      ? `${window.location.origin}${window.location.pathname}?torneo=${torneoConfig.torneoId}`
      : `${window.location.origin}${window.location.pathname}?ronda=${rondaId}`;
    const label = esTorneo ? "¡Link del torneo copiado!" : "¡Link copiado!";
    if (navigator.clipboard) { navigator.clipboard.writeText(url); setShareMsg(label); setTimeout(()=>setShareMsg(""),2500); }
    else { setShareMsg(esTorneo ? `Código torneo: ${torneoConfig.torneoId}` : `Código: ${rondaId}`); setTimeout(()=>setShareMsg(""),4000); }
  };

  const getDisplay = (pi, h) => scores[pi]?.[h]===null ? pars[h] : scores[pi]?.[h];
  const hcEf = (p) => nHoles <= 9 ? Math.ceil(p.hc/2) : p.hc;
  const liveNets = players.map((p,i) => (toArr(scores[i])).reduce((a,v,j)=>a+(v===null?pars[j]:v),0) - hcEf(p));
  const par = pars[hole] || 4;
  const n = sel.size, pot = apuesta * n;

  function marcasPtsHole(pi) {
    if (!marcas[hole]) return 0;
    let pts = 0;
    MARCAS_MULTI.forEach(m => { if (marcas[hole].multi[pi][m.key]) pts += m.pts; });
    if (marcas[hole].oyes===pi) pts += 1;
    if (marcas[hole].regulation===pi) pts += 1;
    return pts;
  }

  const appSt = { fontSize:14, fontFamily:"-apple-system,sans-serif", color:D.text, background:D.bg, minHeight:"100vh", maxWidth:420, margin:"0 auto", paddingBottom:32 };
  const tog = (a) => ({ flex:1, padding:9, border:`1px solid ${a?D.gold:D.border}`, borderRadius:10, background:a?D.goldDim:"transparent", color:a?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" });

  // ── RETOMAR RONDA EN MODO TORNEO ──
  if (screen === "torneo-resume" && torneoConfig?.rondaActiva) {
    const ra = torneoConfig.rondaActiva;
    const ps = Array.isArray(ra.players) ? ra.players : Object.values(ra.players||{});
    const h = ra.hole || 0;

    const reanudar = () => {
      const basePares = CAMPOS[campo].pares || Array(18).fill(4);
      const p = basePares.slice(0, nHoles);

      // Restaurar scores asegurando que cada jugador tenga exactamente nHoles entradas
      const sc = ps.map((_, pi) => {
        const rawRow = Array.isArray(ra.scores)
          ? ra.scores[pi]
          : Object.values(ra.scores||{})[pi];
        const row = Array.isArray(rawRow) ? rawRow : Object.values(rawRow||{});
        // Pad o trim al tamaño correcto
        const padded = Array(nHoles).fill(null);
        for (let i = 0; i < Math.min(row.length, nHoles); i++) {
          padded[i] = row[i] ?? null;
        }
        return padded;
      });

      // Restaurar marcas
      const rawMarcas = ra.marcas
        ? (Array.isArray(ra.marcas) ? ra.marcas : Object.values(ra.marcas))
        : [];
      const mc = Array(nHoles).fill(null).map((_, hi) => {
        const m = rawMarcas[hi];
        if (!m) return emptyMarca(ps.length);
        return {
          multi: Array.isArray(m.multi) ? m.multi : Object.values(m.multi||{}).map(r => typeof r === 'object' ? r : {}),
          oyes: m.oyes ?? null,
          regulation: m.regulation ?? null,
        };
      });

      const tj = normalizeTarjetas(ra.tarjetas);

      setPlayers(ps);
      setScores(sc);
      setMarcas(mc);
      setTarjetas(tj);
      setHole(h);
      setPars(p);
      setTab("score");
      setGrupoNombre(torneoConfig.grupoNombre || "Mi Grupo");
      // Restaurar abandonos
      const abandonosGuardados = ra.abandonos ? (Array.isArray(ra.abandonos) ? ra.abandonos : Object.values(ra.abandonos)) : [];
      setCastigos(abandonosGuardados);

      // Buscar el rondaId en localStorage, si no hay generar uno nuevo
      let rid = null;
      try {
        const saved = localStorage.getItem("h19-ronda-activa");
        if (saved) {
          const data = JSON.parse(saved);
          if (data.rondaId) rid = data.rondaId;
        }
      } catch(e) {}
      if (!rid) rid = Math.random().toString(36).substring(2,8).toUpperCase();
      setRondaId(rid);
      // Guardar estado actual en localStorage
      const state = { players:ps, pars:p, scores:sc, marcas:mc, tarjetas:tj, hole:h, campo, status:"en_juego", rondaId:rid, grupoNombre:torneoConfig.grupoNombre };
      saveToLocal(state);

      setScreen("score");
    };

    return (
      <div style={appSt}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12, padding:32, textAlign:"center" }}>
          <div style={{ fontSize:40 }}>⛳</div>
          <div style={{ fontSize:18, fontWeight:700, color:D.gold }}>{torneoConfig.grupoNombre}</div>
          <div style={{ fontSize:13, color:D.textSub }}>{torneoConfig.nombre}</div>
          <div style={{ padding:"10px 16px", background:D.greenBg, border:`1px solid ${D.success}`, borderRadius:12, marginTop:8 }}>
            <div style={{ fontSize:13, fontWeight:700, color:D.success, marginBottom:4 }}>⛳ Ronda en curso encontrada</div>
            <div style={{ fontSize:12, color:D.textSub }}>Hoyo {h+1} · {ps.length} jugadores</div>
            <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>
              {ps.map(p => p.name).join(", ")}
            </div>
          </div>
          <Btn onClick={reanudar}>▶ Continuar desde hoyo {h+1}</Btn>
        </div>
      </div>
    );
  }

  // ── INICIO AUTOMÁTICO EN MODO TORNEO CON JUGADORES PRE-ASIGNADOS ──
  if (screen === "score-torneo-init" && torneoConfig?.playersPreasignados?.length >= 1) {
    const ps = torneoConfig.playersPreasignados;
    const basePares = CAMPOS[campo]?.pares || Array(18).fill(4);
    // NO reordenar pars - los scores siempre van en orden 0,1,2...
    // hoyoSalida solo afecta el display y el hoyo inicial
    const p = basePares.slice(0, nHoles);
    if (players.length === 0) {
      const initScores = ps.map(() => Array(nHoles).fill(null));
      const initMarcas = Array(nHoles).fill(null).map(() => emptyMarca(ps.length));
      const initTarjetas = emptyTarjetas();
      const rid = Math.random().toString(36).substring(2,8).toUpperCase();
      setRondaId(rid); setPlayers(ps); setPars(p);
      setScores(initScores); setMarcas(initMarcas); setTarjetas(initTarjetas);
      const hoyoInicial = (torneoConfig.hoyoSalida||1) - 1;
      setCastigos([]); try{localStorage.removeItem("h19-castigos");}catch(e){} setHole(hoyoInicial); setTab("score"); setResults(null);
      setGrupoNombre(torneoConfig.grupoNombre || "Mi Grupo");
      const state = { players:ps, pars:p, scores:initScores, marcas:initMarcas, tarjetas:initTarjetas, hole:hoyoInicial, campo, status:"en_juego", rondaId:rid, grupoNombre:torneoConfig.grupoNombre, hoyoSalida:torneoConfig.hoyoSalida||1 };
      saveToLocal(state);
      try { set(ref(db, `rondas/${rid}`), { ...state, createdAt:Date.now(), updatedAt:Date.now() }); } catch(e) {}
      // Solo guardar en torneos/ si hay un torneoId real
      if (torneoConfig.torneoId && torneoConfig.grupoId) {
        try { set(ref(db, `torneos/${torneoConfig.torneoId}/grupos/${torneoConfig.grupoId}`), {
          nombre: torneoConfig.grupoNombre, players:ps, scores:initScores, marcas:initMarcas, tarjetas:initTarjetas, hole:hoyoInicial, status:"en_juego", hoyoSalida:torneoConfig.hoyoSalida||1, updatedAt:Date.now()
        }); } catch(e) {}
      }
    }
    return (
      <div style={appSt}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"center", flexDirection:"column", gap:12, padding:40, textAlign:"center" }}>
          <div style={{ fontSize:40 }}>⛳</div>
          <div style={{ fontSize:18, fontWeight:700, color:D.gold }}>{torneoConfig.grupoNombre}</div>
          <div style={{ fontSize:13, color:D.textSub }}>{torneoConfig.nombre}</div>
          <div style={{ fontSize:12, color:D.textSub, marginTop:8 }}>
            {ps.length} jugadores asignados:
          </div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:8, justifyContent:"center", marginBottom:16 }}>
            {ps.map(p => (
              <div key={p.id} style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 12px", background:D.goldDim, borderRadius:20, border:`1px solid ${D.gold}44` }}>
                <Avatar name={p.name} id={p.id} size={22} />
                <span style={{ fontSize:12, fontWeight:600 }}>{p.name} · HC {nHoles<=9?Math.ceil(p.hc/2):p.hc}{nHoles<=9?" ("+p.hc+"/2)":""}</span>
              </div>
            ))}
          </div>
          <Btn onClick={() => setScreen("score")}>🏌️ Iniciar ronda del grupo</Btn>
        </div>
      </div>
    );
  }

  // ── NOMBRE DEL GRUPO (solo en modo torneo sin jugadores pre-asignados) ──
  if (screen === "grupo-nombre" && torneoConfig) return (
    <div style={appSt}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px", textAlign:"center" }}>
        <div style={{ fontSize:22, fontWeight:900, color:D.gold }}>H19 - Torneo</div>
        <div style={{ fontSize:13, color:D.textSub, marginTop:2 }}>{torneoConfig.nombre}</div>
      </div>
      <div style={{ padding:"24px 16px", display:"flex", flexDirection:"column", gap:16, alignItems:"center" }}>
        <div style={{ textAlign:"center" }}>
          <div style={{ fontSize:32, marginBottom:8 }}>🏌️</div>
          <div style={{ fontSize:16, fontWeight:700, color:D.text, marginBottom:4 }}>¿Cómo se llama tu grupo?</div>
          <div style={{ fontSize:12, color:D.textSub }}>Ej: "Grupo 1", "Los Chacales A", "Salida 8am"</div>
        </div>
        <input value={grupoNombre} onChange={e=>setGrupoNombre(e.target.value)} placeholder="Nombre del grupo"
          style={{ width:"100%", padding:"14px 16px", border:`1px solid ${D.border}`, borderRadius:12, background:D.surface, color:D.text, fontSize:16, textAlign:"center", boxSizing:"border-box" }} />
        <div style={{ width:"100%", padding:"10px 14px", background:D.goldDim, borderRadius:10, fontSize:12, color:D.gold }}>
          <div style={{ fontWeight:700, marginBottom:4 }}>📋 Configuración del torneo:</div>
          <div>{CAMPOS[torneoConfig.campo]?.nombre} · {torneoConfig.nHoles} hoyos · Salida hoyo {torneoConfig.hoyoSalida||1}</div>
          <div>Score {"$"+String(torneoConfig.apuesta)} · Marcas {"$"+String(torneoConfig.marcaVal)} · Tarjetas {"$"+String(torneoConfig.tarjetaVal)}</div>
        </div>
        <Btn onClick={() => { if (grupoNombre.trim()) setScreen("dir"); }} disabled={!grupoNombre.trim()}>
          Continuar ->
        </Btn>
        <button onClick={onExit} style={{ fontSize:13, color:D.textSub, background:"none", border:"none", cursor:"pointer" }}>Volver</button>
      </div>
    </div>
  );

  // ── DIRECTORIO ──
  if (screen==="dir") return (
    <div style={appSt}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:28, fontWeight:900, color:D.gold }}>H19</div>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
        <div style={{ fontSize:11, color:D.textSub, letterSpacing:2, textTransform:"uppercase", marginTop:2 }}>Admin</div>
      </div>
      <div style={{ padding:"12px 12px" }}>
        <TabBar tabs={[{key:"dir",label:"👥 Jugadores"},{key:"hist",label:"📋 Historial"},{key:"grupos",label:"🤝 Grupos"},{key:"sel",label:"⛳ Nueva ronda"}]} active="dir" onChange={k => { if(k==="sel") setScreen("sel"); if(k==="hist") setScreen("hist"); if(k==="grupos") setScreen("admin-grupos"); }} />
        {Object.keys(whsHIMap).length > 0 && (() => {
          const conHI = Object.values(whsHIMap).filter(w => w.hiEstablecido && w.hi != null);
          const sinHI = Object.values(whsHIMap).filter(w => !w.hiEstablecido);
          const difieren = dir.filter(p => {
            const w = whsHIMap[p.name];
            return w?.hiEstablecido && w.hi != null && Math.abs(w.hi - p.hc) > 1;
          });
          return (
            <div style={{ background:"#1A2A1A", border:"1px solid #4CAF5044", borderRadius:10, padding:"10px 12px", marginBottom:10 }}>
              <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:6 }}>
                <div style={{ fontSize:11, fontWeight:700, color:"#4CAF50" }}>WHS Handicap Engine</div>
                <div style={{ fontSize:10, color:D.textSub }}>{conHI.length} con HI · {sinHI.length} en progreso</div>
              </div>
              {difieren.length > 0 && (
                <div style={{ fontSize:10, color:"#DDAA00" }}>
                  {"⚠ " + difieren.length + " jugador" + (difieren.length>1?"es":"") + " con diferencia HC actual vs WHS HI"}
                </div>
              )}
            </div>
          );
        })()}
        {torneoConfig && (
          <div style={{ background:D.goldDim, border:`1px solid ${D.gold}`, borderRadius:12, padding:"12px 16px", marginBottom:12 }}>
            <div style={{ fontSize:13, fontWeight:700, color:D.gold, marginBottom:4 }}>🏆 Modo Torneo</div>
            <div style={{ fontSize:12, color:D.textSub }}>{torneoConfig.nombre}</div>
            <div style={{ fontSize:11, color:D.textSub, marginTop:2 }}>Grupo: <strong>{grupoNombre}</strong> · {CAMPOS[torneoConfig.campo]?.nombre} · {torneoConfig.nHoles} hoyos</div>
          </div>
        )}
        {savedRonda && (
          <div style={{ background:D.greenBg, border:`1px solid ${D.success}`, borderRadius:12, padding:"12px 16px", marginBottom:12 }}>
            <div style={{ fontSize:13, fontWeight:700, color:D.success, marginBottom:4 }}>⛳ Ronda guardada encontrada</div>
            <div style={{ fontSize:11, color:D.textSub, marginBottom:10 }}>Hoyo {(savedRonda.hole||0)+1} · {savedRonda.players?.length||0} jugadores</div>
            <div style={{ display:"flex", gap:8 }}>
              <button onClick={resumeRonda} style={{ flex:1, padding:8, border:"none", borderRadius:8, background:D.success, color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer" }}>▶ Continuar</button>
              <button onClick={() => { localStorage.removeItem("h19-ronda-activa"); setSavedRonda(null); }} style={{ flex:1, padding:8, border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>Descartar</button>
            </div>
          </div>
        )}
        <Card>
          <SLabel>Miembros del grupo</SLabel>
          {dir.length===0 && <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>No hay jugadores aún</div>}
          {dir.slice().sort((a,b)=>a.name.localeCompare(b.name)).map((p, idx) => {
            const ultimosNombres = new Set((historial[0]?.jugadores||[]).map(j=>j.name));
            const jugoUltima = ultimosNombres.has(p.name);
            return (
            <React.Fragment key={p.id}>
            <div style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 0", borderBottom:idx<dir.length-1?`1px solid ${D.border}`:"none" }}>
              <div style={{ position:"relative" }}>
                <Avatar name={p.name} id={p.id} size={36} />
                {jugoUltima && <div title="Jugó la última ronda" style={{ position:"absolute", bottom:-2, right:-2, width:12, height:12, borderRadius:"50%", background:D.success, border:`2px solid ${D.surface}` }} />}
              </div>
              <div style={{ flex:1 }}>
                <div style={{ fontSize:14, fontWeight:600 }}>{p.name} <span style={{ fontSize:10, color:D.textSub, fontWeight:400 }}>{fmtPlayerId(p.id)}</span></div>
                {editingHC===p.id ? (
                  <div style={{ display:"flex", alignItems:"center", gap:6, marginTop:4 }}>
                    <span style={{ fontSize:11, color:D.gold }}>HC</span>
                    <input type="number" min="0" max="54" defaultValue={p.hc} autoFocus
                      onBlur={e => { const v=Math.max(0,parseInt(e.target.value)||0); saveDir(dir.map(d=>d.id===p.id?{...d,hc:v}:d)); setEditingHC(null); }}
                      style={{ width:56, padding:"4px 8px", border:`1px solid ${D.gold}`, borderRadius:8, background:D.surface, color:D.gold, fontSize:13, fontWeight:700, textAlign:"center" }} />
                    <span style={{ fontSize:11, color:D.textSub }}>Enter para guardar</span>
                  </div>
                ) : (
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginTop:2, flexWrap:"wrap" }}>
                    <div style={{ fontSize:11, color:D.gold, cursor:"pointer" }} onClick={() => setEditingHC(p.id)}>
                      HC {p.hc} <span style={{ color:D.textDim, fontSize:10 }}>· toca para editar</span>
                    </div>
                    {whsHIMap[p.name] && (
                      <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                        <div style={{ width:1, height:10, background:D.border }} />
                        {whsHIMap[p.name].hiEstablecido && whsHIMap[p.name].hi != null ? (
                          <div style={{ fontSize:11, color:"#4CAF50", fontWeight:700 }}>
                            {"WHS " + whsHIMap[p.name].hi.toFixed(1)}
                            {whsHIMap[p.name].lowHI != null && whsHIMap[p.name].lowHI < whsHIMap[p.name].hi && (
                              <span style={{ fontSize:9, color:D.textSub }}>{" · Low " + whsHIMap[p.name].lowHI.toFixed(1)}</span>
                            )}
                          </div>
                        ) : (
                          <div style={{ fontSize:10, color:D.textSub }}>
                            {"WHS: " + (whsHIMap[p.name].totalHoyos || 0) + "/54 hoyos"}
                          </div>
                        )}
                      </div>
                    )}
                    {ricMapAdmin[p.id] && (() => {
                      const rp = ricMapAdmin[p.id];
                      const confColor = rp.confiabilidad==="alta"?"#4CAF50":rp.confiabilidad==="media"?D.gold:D.textSub;
                      return (
                        <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                          <div style={{ width:1, height:10, background:D.border }} />
                          <div style={{ fontSize:11, color:D.gold, fontWeight:700 }}>
                            RIC {rp.ric}
                            <span style={{ fontSize:9, color:confColor, marginLeft:4, fontWeight:400 }}>
                              {rp.confiabilidad==="alta"?"●":rp.confiabilidad==="media"?"◑":"○"}
                              {!rp.whcValido && " P"}
                            </span>
                          </div>
                        </div>
                      );
                    })()}
                  </div>
                )}
              </div>
              <button onClick={() => setEditingHC(editingHC===p.id?null:p.id)} style={{ padding:"5px 10px", border:`1px solid ${editingHC===p.id?D.gold:D.border}`, borderRadius:8, background:editingHC===p.id?D.goldDim:"transparent", color:editingHC===p.id?D.gold:D.textSub, fontSize:11, cursor:"pointer" }}>
                {editingHC===p.id ? "✓ Listo" : "Editar HC"}
              </button>
              {/* Botón aplicar WHS HI si difiere del HC actual */}
              {(() => {
                const w = whsHIMap[p.name];
                if (!w?.hiEstablecido || w.hi == null) return null;
                const whsRound = Math.round(w.hi);
                if (whsRound === p.hc) return null;
                return (
                  <button onClick={() => saveDir(dir.map(d=>d.id===p.id?{...d,hc:whsRound}:d))}
                    style={{ padding:"5px 8px", border:"1px solid #4CAF5044", borderRadius:8, background:"#1A2A1A", color:"#4CAF50", fontSize:10, fontWeight:700, cursor:"pointer", whiteSpace:"nowrap" }}>
                    {"→ WHS " + w.hi.toFixed(1)}
                  </button>
                );
              })()}
              {/* Botón NIP — Fase 2 */}
              <button onClick={() => { setNipPanelPlayerId(nipPanelPlayerId===p.id?null:p.id); setNipInput(""); setNipConfirm(""); setNipMsg(null); }}
                style={{ padding:"5px 8px", border:`1px solid ${p.nipHash?"#4CAF5044":D.border}`, borderRadius:8, background:p.nipHash?"#1A2A1A":"transparent", color:p.nipHash?"#4CAF50":D.textSub, fontSize:11, cursor:"pointer", whiteSpace:"nowrap" }}>
                {p.nipHash ? "🔑 ✓" : "🔑 NIP"}
              </button>
              {confirmDelete===p.id ? (
                <div style={{ display:"flex", alignItems:"center", gap:6 }}>
                  <span style={{ fontSize:11, color:D.danger, whiteSpace:"nowrap" }}>¿Eliminar?</span>
                  <button onClick={() => { removePlayer(p.id); setConfirmDelete(null); }} style={{ padding:"5px 10px", border:`1px solid ${D.danger}`, borderRadius:8, background:D.redBg, color:D.danger, fontSize:11, fontWeight:700, cursor:"pointer" }}>Sí</button>
                  <button onClick={() => setConfirmDelete(null)} style={{ padding:"5px 10px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>No</button>
                </div>
              ) : (
                <button onClick={() => setConfirmDelete(p.id)} style={{ padding:"5px 8px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:11, cursor:"pointer" }}>✕</button>
              )}
            </div>
            {/* Panel inline de asignación de NIP */}
            {nipPanelPlayerId===p.id && (
              <div style={{ background:D.bg, border:`1px solid ${D.gold}44`, borderRadius:10, padding:"12px 14px", margin:"4px 0 8px", display:"flex", flexDirection:"column", gap:10 }}>
                <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>🔑 Asignar NIP a {p.name}</div>
                <div style={{ fontSize:11, color:D.textSub }}>El jugador usará este NIP de 4–6 dígitos para acceder a la app. Se guarda encriptado.</div>
                <div style={{ display:"flex", gap:8 }}>
                  <input type="password" inputMode="numeric" maxLength={6} value={nipInput} onChange={e=>setNipInput(e.target.value.replace(/\D/g,""))} placeholder="NIP (4-6 dígitos)"
                    style={{ flex:1, padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:16, textAlign:"center", letterSpacing:6, fontWeight:700 }} />
                  <input type="password" inputMode="numeric" maxLength={6} value={nipConfirm} onChange={e=>setNipConfirm(e.target.value.replace(/\D/g,""))} placeholder="Confirmar"
                    style={{ flex:1, padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:16, textAlign:"center", letterSpacing:6, fontWeight:700 }} />
                </div>
                {nipMsg && <div style={{ fontSize:12, color:nipMsg.ok?D.success:D.danger, fontWeight:600 }}>{nipMsg.text}</div>}
                <div style={{ display:"flex", gap:8 }}>
                  <button onClick={() => handleAsignarNIP(p.id)} disabled={nipSaving||nipInput.length<4}
                    style={{ flex:1, padding:"10px", border:"none", borderRadius:10, background:nipInput.length>=4?D.success:"#999", color:"#fff", fontSize:13, fontWeight:700, cursor:nipInput.length>=4?"pointer":"default" }}>
                    {nipSaving ? "Guardando…" : "Guardar NIP"}
                  </button>
                  <button onClick={() => { setNipPanelPlayerId(null); setNipInput(""); setNipConfirm(""); setNipMsg(null); }}
                    style={{ padding:"10px 14px", border:`1px solid ${D.border}`, borderRadius:10, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
                    Cancelar
                  </button>
                </div>
              </div>
            )}
            </React.Fragment>
          )})}
        </Card>
        <Card>
          <SLabel>Agregar jugador</SLabel>
          <div style={{ display:"flex", gap:8 }}>
            <input value={newName} onChange={e=>setNewName(e.target.value)} placeholder="Nombre" style={{ flex:1, padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14 }} />
            <input value={newHC} onChange={e=>setNewHC(e.target.value)} type="number" min="0" max="54" placeholder="HC" style={{ width:56, padding:"10px 8px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14, textAlign:"center" }} />
            <button onClick={addPlayer} style={{ padding:"10px 14px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>+ Agregar</button>
          </div>
        </Card>
        <button onClick={() => {
          const ultimosNombres = new Set((historial[0]?.jugadores||[]).map(j=>j.name));
          const lines = [
            `📋 *H19 Golf — Reporte de Handicaps*`,
            `_Actualizado al ${new Date().toLocaleDateString('es-MX')}_`,
            ``,
            ...dir.slice().sort((a,b)=>a.hc-b.hc).map(p => `${ultimosNombres.has(p.name)?"🟢":"⚪"} ${p.name} — HC ${p.hc}`),
            ``,
            `🟢 = Jugó la última ronda${historial[0]?.nombre ? ` (${historial[0].nombre})` : ""}`,
          ].join("\n");
          const url = `https://wa.me/?text=${encodeURIComponent(lines)}`;
          window.open(url, "_blank");
        }} style={{ width:"100%", padding:"12px", border:"none", borderRadius:12, background:"#25D366", color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer", marginBottom:10 }}>
          💬 Compartir reporte de handicaps
        </button>
        <Btn onClick={() => setScreen("sel")}>⛳ Iniciar ronda</Btn>
        <button onClick={() => setScreen("bar-config")} style={{ width:"100%", marginTop:10, padding:"12px", border:"none", borderRadius:12, background:"linear-gradient(135deg,#5C4200,#8B6914)", color:"#D4A843", fontSize:14, fontWeight:800, cursor:"pointer" }}>🍹 Configurar BAR</button>
      </div>
    </div>
  );

  // ── ADMIN GRUPOS ──
  if (screen==="admin-grupos") return (
    <div style={appSt}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:28, fontWeight:900, color:D.gold }}>H19</div>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
        <div style={{ fontSize:11, color:D.textSub, letterSpacing:2, textTransform:"uppercase", marginTop:2 }}>Admin</div>
      </div>
      <div style={{ padding:"12px 12px" }}>
        <TabBar tabs={[{key:"dir",label:"👥 Jugadores"},{key:"hist",label:"📋 Historial"},{key:"grupos",label:"🤝 Grupos"},{key:"sel",label:"⛳ Nueva ronda"}]} active="grupos" onChange={k => { if(k==="dir") setScreen("dir"); if(k==="hist") setScreen("hist"); if(k==="sel") setScreen("sel"); }} />
        <AdminGruposPanel directorio={dir} onBack={() => setScreen("dir")} />
      </div>
    </div>
  );

  // ── BAR CONFIG (Admin) ──
  if (screen==="bar-config") return <BarAdminScreen onExit={() => setScreen("dir")} />;

  // ── HISTORIAL ──
  if (screen==="hist") return (
    <div style={appSt}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:28, fontWeight:900, color:D.gold }}>H19</div>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
      </div>
      <div style={{ padding:"12px 12px" }}>
        <TabBar tabs={[{key:"dir",label:"👥 Jugadores"},{key:"hist",label:"📋 Historial"},{key:"grupos",label:"🤝 Grupos"},{key:"sel",label:"⛳ Nueva ronda"}]} active="hist" onChange={k => { if(k==="dir") setScreen("dir"); if(k==="sel") setScreen("sel"); if(k==="grupos") setScreen("admin-grupos"); }} />

        {/* Sub-tabs: Rondas vs Torneos */}
        <div style={{ display:"flex", gap:8, marginBottom:12 }}>
          <button onClick={() => setHistTab("rondas")} style={{ flex:1, padding:"9px", border:`1px solid ${histTab==="rondas"?D.gold:D.border}`, borderRadius:10, background:histTab==="rondas"?D.goldDim:"transparent", color:histTab==="rondas"?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>
            🏌️ Rondas ({historial.length})
          </button>
          <button onClick={() => setHistTab("torneos")} style={{ flex:1, padding:"9px", border:`1px solid ${histTab==="torneos"?D.gold:D.border}`, borderRadius:10, background:histTab==="torneos"?D.goldDim:"transparent", color:histTab==="torneos"?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer" }}>
            🏆 Torneos ({historialTorneos.length})
          </button>
        </div>

        {/* ── RONDAS ── */}
        {histTab === "rondas" && (
          <Card>
            <SLabel>Rondas jugadas</SLabel>
            {historial.length === 0 && (
              <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>No hay rondas guardadas aún</div>
            )}
          {historial.map((r, idx) => {
            const isOpen = expandedHist === r.id;
            return (
            <div key={r.id} style={{ padding:"12px 0", borderBottom:idx<historial.length-1?`1px solid ${D.border}`:"none" }}>
              <div onClick={() => setExpandedHist(isOpen ? null : r.id)} style={{ cursor:"pointer" }}>
                <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:4 }}>
                  <div style={{ fontSize:14, fontWeight:700 }}>{r.nombre}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>{r.fecha}</div>
                </div>
                <div style={{ fontSize:12, color:D.textSub, marginBottom:6 }}>
                  {CAMPOS[r.campo]?.nombre || r.campo} · {r.nHoles} hoyos · {r.jugadores?.length || 0} jugadores
                </div>
                <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
                  <div style={{ fontSize:12, background:D.goldDim, color:D.gold, padding:"2px 10px", borderRadius:10, fontWeight:700 }}>
                    🏆 {r.ganador} ({r.netGanador} neto)
                  </div>
                  <div style={{ fontSize:11, color:D.textSub }}>{isOpen ? "▲ Ocultar" : "▼ Ver desglose"}</div>
                </div>
              </div>
              {isOpen && r.jugadores && (
                <div style={{ marginTop:10, background:D.bg, borderRadius:10, padding:10 }}>
                  {r.jugadores.slice().sort((a,b)=>a.neto-b.neto).map((j, pos) => (
                    <div key={j.name} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 0", borderBottom:pos<r.jugadores.length-1?`1px solid ${D.border}`:"none" }}>
                      <div style={{ width:20, fontSize:12, fontWeight:900, color:pos===0?D.gold:D.textSub }}>{pos+1}</div>
                      <div style={{ flex:1 }}>
                        <div style={{ fontSize:13, fontWeight:600 }}>{j.name}</div>
                        <div style={{ fontSize:10, color:D.textSub }}>HC {j.hc} · {j.bruto} bruto · {j.neto} neto</div>
                      </div>
                      <div style={{ textAlign:"right" }}>
                        <div style={{ fontSize:13, fontWeight:900, color:j.total>=0?D.success:D.danger }}>
                          {j.total>=0?`+$${j.total}`:`-$${Math.abs(j.total)}`}
                        </div>
                        <div style={{ fontSize:9, color:D.textDim }}>
                          Score ${j.scoreMoney} · Marcas ${j.marcasMoney} ({j.marcasPts}pts{j.marcasVentaja>0?` incl. ⭐×${j.marcasVentaja}`:""}) · Tarj ${j.tarjetasMoney} ({j.tarjetasCount})
                        </div>
                      </div>
                    </div>
                  ))}

                  {r.marcas && r.playerNames && (() => {
                    const psR = r.playerNames.map((n,i)=>({name:n, opts:r.playerOptsArr?.[i]}));
                    const eventos = calcMarcasResumen(psR, r.marcas);
                    const otorgadas = calcMarcasOtorgadas(eventos);
                    const marcaValEf = r.marcaVal ?? 10;
                    const nActR = Math.max(nActivosMarcas(psR), 1);
                    return eventos.length > 0 ? (
                      <div style={{ marginTop:12 }}>
                        <div style={{ fontSize:11, fontWeight:700, color:D.textSub, marginBottom:6, textTransform:"uppercase", letterSpacing:1 }}>⭐ Resumen de marcas</div>
                        {otorgadas.length > 0 && (
                          <div style={{ marginBottom:8, padding:"6px 8px", background:D.surface, borderRadius:6, border:`1px solid ${D.border}` }}>
                            <div style={{ fontSize:9, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:4 }}>Otorgadas</div>
                            {otorgadas.map((o,i) => (
                              <div key={i} style={{ display:"flex", alignItems:"center", gap:6, padding:"3px 0", borderBottom:i<otorgadas.length-1?`1px solid ${D.border}44`:"none" }}>
                                <div style={{ flex:1, fontSize:11, fontWeight:600 }}>{o.name}</div>
                                <div style={{ fontSize:10, color:D.textSub }}>{o.count} marca{o.count!==1?"s":""}</div>
                                <div style={{ fontSize:11, fontWeight:700, color:D.gold, minWidth:44, textAlign:"right" }}>+${(o.ptsTotal * marcaValEf * (nActR-1)).toFixed(0)}</div>
                              </div>
                            ))}
                          </div>
                        )}
                        {eventos.map((ev, i) => (
                          <div key={i} style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0" }}>
                            <div style={{ fontSize:11, color:D.textDim, width:42 }}>{ev.hole>0?`Hoyo ${ev.hole}`:"HC"}</div>
                            <div style={{ flex:1, fontSize:12 }}>{ev.label}</div>
                            <div style={{ fontSize:12, fontWeight:700, color:D.gold }}>{ev.playerName}</div>
                          </div>
                        ))}
                      </div>
                    ) : null;
                  })()}

                  {r.scoresPorHoyo && r.pars && (
                    <div style={{ marginTop:12, overflowX:"auto" }}>
                      <div style={{ fontSize:11, fontWeight:700, color:D.textSub, marginBottom:6, textTransform:"uppercase", letterSpacing:1 }}>🏌️ Tarjeta hoyo por hoyo</div>
                      <table style={{ width:"100%", borderCollapse:"collapse", fontSize:11, minWidth:r.pars.length*32+90 }}>
                        <thead>
                          <tr>
                            <th style={{ textAlign:"left", padding:"4px 6px", color:D.textSub, position:"sticky", left:0, background:D.bg }}>Hoyo</th>
                            {r.pars.map((par, h) => (
                              <th key={h} style={{ padding:"4px 4px", color:D.textDim, fontWeight:600, minWidth:28 }}>{h+1}</th>
                            ))}
                            <th style={{ padding:"4px 6px", color:D.gold, fontWeight:700 }}>Tot</th>
                          </tr>
                          <tr>
                            <td style={{ padding:"2px 6px", color:D.textDim, fontSize:10, position:"sticky", left:0, background:D.bg }}>Par</td>
                            {r.pars.map((par, h) => (
                              <td key={h} style={{ textAlign:"center", padding:"2px 4px", color:D.textDim, fontSize:10 }}>{par}</td>
                            ))}
                            <td style={{ textAlign:"center", padding:"2px 6px", color:D.textDim, fontSize:10, fontWeight:700 }}>{r.pars.reduce((a,b)=>a+b,0)}</td>
                          </tr>
                        </thead>
                        <tbody>
                          {(r.playerNames||[]).map((name, pi) => {
                            const row = r.scoresPorHoyo[pi] || [];
                            const tot = row.reduce((a,b)=>a+(b||0),0);
                            return (
                              <tr key={name} style={{ borderTop:`1px solid ${D.border}` }}>
                                <td style={{ padding:"5px 6px", fontWeight:600, position:"sticky", left:0, background:D.bg, whiteSpace:"nowrap" }}>{name}</td>
                                {row.map((s, h) => (
                                  <td key={h} style={{ textAlign:"center", padding:"3px 1px" }}>
                                    <ScoreCell s={s??null} par={r.pars[h]} size={20} />
                                  </td>
                                ))}
                                <td style={{ textAlign:"center", padding:"5px 6px", fontWeight:900, color:D.gold }}>{tot}</td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      <ScoreLegend />
                    </div>
                  )}

                  {r.tarjetas && (
                    <div style={{ marginTop:12 }}>
                      <div style={{ fontSize:11, fontWeight:700, color:D.textSub, marginBottom:6, textTransform:"uppercase", letterSpacing:1 }}>🃏 Tarjetas ganadas</div>
                      {TARJETAS.map((tj, idx) => {
                        const owner = r.tarjetas[tj.key];
                        if (owner === null || owner === undefined) return null;
                        return (
                          <div key={tj.key} style={{ display:"flex", justifyContent:"space-between", fontSize:12, padding:"4px 0" }}>
                            <span style={{ color:D.textSub }}>{tj.label}</span>
                            <span style={{ fontWeight:700, color:D.danger }}>{r.playerNames?.[owner] || "—"}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {r.hcUpdates && r.hcUpdates.some(u => u.delta !== 0) && (
                    <div style={{ marginTop:12 }}>
                      <div style={{ fontSize:11, fontWeight:700, color:D.textSub, marginBottom:6, textTransform:"uppercase", letterSpacing:1 }}>📊 Ajuste de handicaps</div>
                      {r.hcUpdates.map((u, i) => (
                        <div key={u.id||i} style={{ display:"flex", justifyContent:"space-between", fontSize:12, padding:"3px 0" }}>
                          <span style={{ fontWeight:600 }}>{u.name}</span>
                          <span style={{ color: u.delta > 0 ? D.danger : u.delta < 0 ? D.success : D.textSub, fontWeight:700 }}>
                            {u.delta > 0 ? `+${u.delta}` : u.delta < 0 ? `${u.delta}` : "Sin cambio"} → HC {u.after}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ marginTop:14, paddingTop:10, borderTop:`1px solid ${D.border}`, display:"flex", flexDirection:"column", gap:8 }}>
                    {r.hcUpdates && r.hcUpdates.some(u => u.delta !== 0) && (
                      confirmReaplicarHC === r.id ? (
                        <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                          <span style={{ fontSize:12, color:D.warning||"#F59E0B", flex:1 }}>¿Re-aplicar estos ajustes de HC al directorio actual?</span>
                          <button onClick={() => {
                            const conCambio = r.hcUpdates.filter(u => u.delta !== 0);
                            // Solo aplicar si el HC actual difiere del 'after' esperado
                            const pendientes = conCambio.filter(u => {
                              const jugador = dir.find(p => p.id === u.id);
                              return jugador && jugador.hc !== u.after;
                            });
                            if (pendientes.length === 0) {
                              alert("ℹ️ Los handicaps de esta ronda ya están aplicados correctamente.");
                              setConfirmReaplicarHC(null);
                              return;
                            }
                            const dirActualizado = dir.map(p => {
                              const upd = pendientes.find(u => u.id === p.id);
                              return upd ? { ...p, hc: upd.after } : p;
                            });
                            saveDir(dirActualizado);
                            setConfirmReaplicarHC(null);
                            alert(`✅ Handicaps actualizados: ${pendientes.map(u => `${u.name} → HC ${u.after}`).join(", ")}`);
                          }} style={{ padding:"6px 12px", border:`1px solid ${D.warning||"#F59E0B"}`, borderRadius:8, background:"transparent", color:D.warning||"#F59E0B", fontSize:11, fontWeight:700, cursor:"pointer" }}>Aplicar</button>
                          <button onClick={() => setConfirmReaplicarHC(null)} style={{ padding:"6px 12px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>Cancelar</button>
                        </div>
                      ) : (
                        <button onClick={() => setConfirmReaplicarHC(r.id)} style={{ width:"100%", padding:"8px", border:`1px solid ${D.warning||"#F59E0B"}44`, borderRadius:8, background:"transparent", color:D.warning||"#F59E0B", fontSize:12, cursor:"pointer" }}>⚡ Re-aplicar ajuste de HC</button>
                      )
                    )}
                    {confirmDeleteHist === r.id ? (
                      <div style={{ display:"flex", alignItems:"center", gap:8 }}>
                        <span style={{ fontSize:12, color:D.danger, flex:1 }}>¿Eliminar esta ronda del historial?</span>
                        <button onClick={() => { remove(ref(db, `historial/${r.id}`)); remove(clubRef(`historial/${r.id}`)).catch(()=>{}); setConfirmDeleteHist(null); setExpandedHist(null); }} style={{ padding:"6px 12px", border:`1px solid ${D.danger}`, borderRadius:8, background:D.redBg, color:D.danger, fontSize:11, fontWeight:700, cursor:"pointer" }}>Sí, eliminar</button>
                        <button onClick={() => setConfirmDeleteHist(null)} style={{ padding:"6px 12px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>Cancelar</button>
                      </div>
                    ) : (
                      <button onClick={() => setConfirmDeleteHist(r.id)} style={{ width:"100%", padding:"8px", border:`1px solid ${D.danger}44`, borderRadius:8, background:"transparent", color:D.danger, fontSize:12, cursor:"pointer" }}>🗑️ Eliminar ronda</button>
                    )}
                  </div>
                </div>
              )}
            </div>
            );
          })}
          </Card>
        )}

        {/* ── TORNEOS ── */}
        {histTab === "torneos" && (
          <Card>
            <SLabel>Torneos finalizados</SLabel>
            {historialTorneos.length === 0 && (
              <div style={{ textAlign:"center", color:D.textSub, padding:24, fontSize:13 }}>No hay torneos guardados aún</div>
            )}
            {historialTorneos.map((t, idx) => {
              const isOpen = expandedTorneoHist === t.id;
              const grupos = t.grupos ? Object.entries(t.grupos) : [];
              const fecha = t.resumenGlobal?.fecha || (t.createdAt ? new Date(t.createdAt).toLocaleDateString('es-MX') : "—");
              const rg = t.resumenGlobal; // resumen global con todos los jugadores
              const totalJugadores = rg?.jugadores?.length || grupos.reduce((sum,[,g])=>sum+(Array.isArray(g.players)?g.players:Object.values(g.players||{})).length,0);
              const ganadorNombre = rg?.ganador || "—";
              return (
                <div key={t.id} style={{ padding:"12px 0", borderBottom:idx<historialTorneos.length-1?`1px solid ${D.border}`:"none" }}>
                  <div onClick={() => { setExpandedTorneoHist(isOpen ? null : t.id); setExpandedGrupoHist(null); }} style={{ cursor:"pointer" }}>
                    <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:4 }}>
                      <div style={{ fontSize:14, fontWeight:700 }}>{t.nombre}</div>
                      <div style={{ fontSize:11, color:D.textSub }}>{fecha}</div>
                    </div>
                    <div style={{ fontSize:12, color:D.textSub, marginBottom:4 }}>
                      {CAMPOS[t.campo]?.nombre||t.campo} · {t.nHoles} hoyos · {grupos.length} grupos · {totalJugadores} jugadores
                    </div>
                    {rg && <div style={{ fontSize:12, background:D.goldDim, color:D.gold, padding:"2px 10px", borderRadius:10, fontWeight:700, display:"inline-block", marginBottom:4 }}>🏆 {ganadorNombre} ({rg.netGanador} neto)</div>}
                    <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between", marginTop:4 }}>
                      <div style={{ fontSize:11, color:D.textSub }}>{isOpen ? "▲ Ocultar grupos" : "▼ Ver grupos"}</div>
                      {confirmDeleteTorneo === t.id ? (
                        <div style={{ display:"flex", gap:6, alignItems:"center" }}>
                          <span style={{ fontSize:11, color:D.danger, fontWeight:700 }}>¿Eliminar?</span>
                          <button onClick={e => { e.stopPropagation(); remove(ref(db, `torneos/${t.id}`)); remove(clubRef(`torneos/${t.id}`)).catch(()=>{}); setExpandedTorneoHist(null); setConfirmDeleteTorneo(null); }}
                            style={{ fontSize:11, color:"#fff", background:D.danger, border:"none", borderRadius:6, padding:"3px 10px", cursor:"pointer", fontWeight:700 }}>
                            Sí, eliminar
                          </button>
                          <button onClick={e => { e.stopPropagation(); setConfirmDeleteTorneo(null); }}
                            style={{ fontSize:11, color:D.textSub, background:"transparent", border:`1px solid ${D.border}`, borderRadius:6, padding:"3px 10px", cursor:"pointer" }}>
                            Cancelar
                          </button>
                        </div>
                      ) : (
                        <button onClick={e => { e.stopPropagation(); setConfirmDeleteTorneo(t.id); }}
                          style={{ fontSize:11, color:D.danger, background:"transparent", border:`1px solid ${D.danger}44`, borderRadius:6, padding:"2px 8px", cursor:"pointer" }}>
                          🗑️ Eliminar
                        </button>
                      )}
                    </div>
                  </div>
                  {isOpen && (
                    <div style={{ marginTop:10, background:D.bg, borderRadius:10, padding:10 }}>

                      {/* ── CLASIFICACIÓN GLOBAL ── */}
                      {rg?.jugadores ? (
                        <div style={{ marginBottom:12 }}>
                          <div style={{ fontSize:11, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:8 }}>🏆 Clasificación global</div>
                          {rg.jugadores.map((j,pos) => (
                            <div key={j.name} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                              <div style={{ width:18, fontSize:12, fontWeight:900, color:pos===0?D.gold:D.textSub }}>{pos+1}</div>
                              <Avatar name={String(j.name||'?')} id={j.name} size={26} />
                              <div style={{ flex:1 }}>
                                <div style={{ fontSize:13, fontWeight:600 }}>{j.name}</div>
                                <div style={{ fontSize:10, color:D.textDim }}>{j.grupoNombre} · HC {j.hc} · {j.bruto} bruto · {j.neto} neto</div>
                              </div>
                              <div style={{ textAlign:"right" }}>
                                <div style={{ fontSize:14, fontWeight:900, color:j.total>=0?D.success:D.danger }}>
                                  {j.total>=0?`+$${j.total}`:`-$${Math.abs(j.total)}`}
                                </div>
                                <div style={{ fontSize:9, color:D.textDim }}>Sc {"$"+String(j.scoreMoney)} · Mk {"$"+String(j.marcasMoney)} · Tj {"$"+String(j.tarjetasMoney)}</div>
                              </div>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div style={{ textAlign:"center", color:D.textDim, fontSize:12, padding:12 }}>Torneo guardado con versión anterior - sin resumen global</div>
                      )}

                      {/* ── DESGLOSE POR GRUPO (tarjeta, marcas, tarjetas) ── */}
                      <div style={{ fontSize:11, fontWeight:700, color:D.textSub, textTransform:"uppercase", letterSpacing:1, marginBottom:8, marginTop:4 }}>Desglose por grupo</div>
                      {grupos.map(([gid, g]) => {
                        const rf = g.resumenFinal;
                        const isGrupoOpen = expandedGrupoHist === gid;
                        return (
                          <div key={gid} style={{ marginBottom:10, paddingBottom:10, borderBottom:`1px solid ${D.border}` }}>
                            <div onClick={() => setExpandedGrupoHist(isGrupoOpen ? null : gid)} style={{ cursor:"pointer", display:"flex", alignItems:"center", justifyContent:"space-between", padding:"6px 0" }}>
                              <div style={{ fontSize:13, fontWeight:700, color:D.gold }}>🏌️ {g.nombre || `Grupo ${gid.slice(-3)}`}</div>
                              <div style={{ fontSize:10, color:D.textSub }}>{isGrupoOpen ? "▲" : "▼ Tarjeta"}</div>
                            </div>
                            {isGrupoOpen && rf && (
                              <div style={{ marginTop:8 }}>
                                {/* Tarjeta hoyo×hoyo */}
                                {rf.scoresPorHoyo && rf.pars && (
                                  <div style={{ overflowX:"auto" }}>
                                    <table style={{ width:"100%", borderCollapse:"collapse", fontSize:10, minWidth:rf.pars.length*26+80 }}>
                                      <thead>
                                        <tr>
                                          <td style={{ padding:"3px 4px", color:D.textDim, position:"sticky", left:0, background:D.bg }}>Par</td>
                                          {toArr(rf.pars).map((par,h) => <td key={h} style={{ textAlign:"center", padding:"2px 2px", color:D.textDim }}>{par}</td>)}
                                          <td style={{ textAlign:"center", padding:"2px 4px", color:D.textSub, fontWeight:700 }}>Tot</td>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {(rf.playerNames||[]).map((name,pi) => {
                                          const row = toArr(rf.scoresPorHoyo[pi]);
                                          return (
                                            <tr key={name} style={{ borderTop:`1px solid ${D.border}` }}>
                                              <td style={{ padding:"4px 4px", fontWeight:600, position:"sticky", left:0, background:D.bg, whiteSpace:"nowrap" }}>{name}</td>
                                              {toArr(rf.pars).map((par,h) => <td key={h} style={{ textAlign:"center", padding:"2px 1px" }}><ScoreCell s={row[h]??null} par={par} size={18} /></td>)}
                                              <td style={{ textAlign:"center", padding:"4px 4px", fontWeight:900, color:D.gold }}>{row.filter(s=>s!=null).reduce((a,b)=>a+b,0)||'-'}</td>
                                            </tr>
                                          );
                                        })}
                                      </tbody>
                                    </table>
                                    <ScoreLegend />
                                  </div>
                                )}
                                {/* Marcas */}
                                {rf.marcas && rf.playerNames && (() => {
                                  const psRf = rf.playerNames.map(name=>({name,opts:{marcas:true}}));
                                  const eventos = calcMarcasResumen(psRf, rf.marcas);
                                  const otorgadas = calcMarcasOtorgadas(eventos);
                                  const marcaValEf = rf.marcaVal ?? 10;
                                  const nActRf = Math.max(nActivosMarcas(psRf), 1);
                                  return eventos.length > 0 ? (
                                    <div style={{ marginTop:8 }}>
                                      <div style={{ fontSize:10, fontWeight:700, color:D.textSub, marginBottom:4, textTransform:"uppercase" }}>⭐ Marcas</div>
                                      {otorgadas.length > 0 && (
                                        <div style={{ marginBottom:6, padding:"5px 7px", background:D.bg, borderRadius:5, border:`1px solid ${D.border}` }}>
                                          <div style={{ fontSize:9, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:1, marginBottom:3 }}>Otorgadas</div>
                                          {otorgadas.map((o,i) => (
                                            <div key={i} style={{ display:"flex", alignItems:"center", gap:6, padding:"2px 0", borderBottom:i<otorgadas.length-1?`1px solid ${D.border}44`:"none" }}>
                                              <div style={{ flex:1, fontSize:10, fontWeight:600 }}>{o.name}</div>
                                              <div style={{ fontSize:9, color:D.textSub }}>{o.count} marca{o.count!==1?"s":""}</div>
                                              <div style={{ fontSize:10, fontWeight:700, color:D.gold, minWidth:38, textAlign:"right" }}>+${(o.ptsTotal * marcaValEf * (nActRf-1)).toFixed(0)}</div>
                                            </div>
                                          ))}
                                        </div>
                                      )}
                                      {eventos.map((ev,i) => (
                                        <div key={i} style={{ display:"flex", gap:6, padding:"3px 0", fontSize:11 }}>
                                          <span style={{ color:D.textDim, width:38 }}>{ev.hole>0?`Hoyo ${ev.hole}`:"HC"}</span>
                                          <span style={{ flex:1 }}>{ev.label}</span>
                                          <span style={{ fontWeight:700, color:D.gold }}>{ev.playerName}</span>
                                        </div>
                                      ))}
                                    </div>
                                  ) : null;
                                })()}
                                {/* Tarjetas */}
                                {rf.tarjetas && (() => {
                                  const conDueno = TARJETAS.filter(tj=>{ const o=rf.tarjetas[tj.key]; return Array.isArray(o)?o.length>0:(o!==null&&o!==undefined); });
                                  return conDueno.length>0 ? (
                                    <div style={{ marginTop:8 }}>
                                      <div style={{ fontSize:10, fontWeight:700, color:D.danger, marginBottom:4, textTransform:"uppercase" }}>🃏 Tarjetas</div>
                                      {conDueno.map(tj=>{
                                        const owner=rf.tarjetas[tj.key];
                                        const names=Array.isArray(owner)?owner.map(i=>rf.playerNames?.[i]).filter(Boolean).join(" · "):rf.playerNames?.[owner]||"-";
                                        return <div key={tj.key} style={{ display:"flex", justifyContent:"space-between", fontSize:11, padding:"2px 0" }}><span style={{ color:D.textSub }}>{tj.label}</span><span style={{ fontWeight:700, color:D.danger }}>{names}</span></div>;
                                      })}
                                    </div>
                                  ) : null;
                                })()}
                              </div>
                            )}
                            {isGrupoOpen && !rf && <div style={{ fontSize:11, color:D.textDim, padding:"6px 0" }}>Sin desglose de tarjeta guardado</div>}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })}
          </Card>
        )}

      </div>
    </div>
  );

  // ── SELECCIÓN ──
  if (screen==="sel") return (
    <div style={appSt}>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"20px 16px 14px" }}>
        <div style={{ display:"flex", alignItems:"center", justifyContent:"space-between" }}>
          <div style={{ fontSize:28, fontWeight:900, color:D.gold }}>H19</div>
          <button onClick={onExit} style={{ fontSize:12, color:D.textSub, background:"none", border:`1px solid ${D.border}`, borderRadius:8, padding:"5px 10px", cursor:"pointer" }}>Salir</button>
        </div>
      </div>
      <div style={{ padding:"12px 12px" }}>
        <TabBar tabs={[{key:"dir",label:"👥 Jugadores"},{key:"sel",label:"⛳ Nueva ronda"}]} active="sel" onChange={k => k==="dir" && setScreen("dir")} />
        <Card>
          <SLabel>Campo</SLabel>
          <CampoSelector campo={campo} setCampo={setCampo} nHoles={nHoles} setNHoles={setNHoles} />
        </Card>
        <Card>
          <SLabel>Hoyos</SLabel>
          <div style={{ display:"flex", gap:8 }}>
            {[9,18].map(h => {
              const bp = CAMPOS[campo].pares || Array(18).fill(4);
              const pt = bp.slice(0,h).reduce((a,b)=>a+b,0);
              return <button key={h} onClick={() => setNHoles(h)} style={tog(nHoles===h)}>{h} hoyos · Par {pt}</button>;
            })}
          </div>
        </Card>
        <Card>
          <SLabel>💰 Apuestas</SLabel>
          {[
            {label:"Score - por jugador", val:apuesta, set:setApuesta},
            {label:"Marcas - por punto",  val:marcaVal, set:setMarcaVal},
            {label:"Tarjetas - por tarjeta", val:tarjetaVal, set:setTarjetaVal},
          ].map(({label,val,set}) => (
            <div key={label} style={{ display:"flex", alignItems:"center", gap:10, padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
              <div style={{ flex:1, fontSize:13, color:D.textSub }}>{label}</div>
              <button onClick={() => set(Math.max(0,val-10))} style={{ width:30,height:30,borderRadius:"50%",border:`1px solid ${D.border}`,background:"transparent",color:D.text,cursor:"pointer",fontSize:18,display:"flex",alignItems:"center",justifyContent:"center" }}>-</button>
              <div style={{ width:50, textAlign:"center", fontSize:15, fontWeight:700, color:D.gold }}>{"$"+String(val)}</div>
              <button onClick={() => set(val+10)} style={{ width:30,height:30,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,cursor:"pointer",fontSize:18,display:"flex",alignItems:"center",justifyContent:"center" }}>+</button>
            </div>
          ))}
        </Card>
        <Card>
          <SLabel>⭐ Ventaja Marcas por HC</SLabel>
          <button onClick={() => setVentajaMarcasLocal(v => !v)}
            style={{ width:"100%", padding:"12px", border:`2px solid ${ventajaMarcasLocal?D.gold:D.border}`, borderRadius:10, background:ventajaMarcasLocal?D.goldDim:"transparent", color:ventajaMarcasLocal?D.gold:D.textSub, fontSize:13, fontWeight:700, cursor:"pointer", letterSpacing:0.3, textAlign:"left", display:"flex", alignItems:"center", gap:10 }}>
            <span style={{ fontSize:20 }}>{ventajaMarcasLocal?"⭐":"☆"}</span>
            <div style={{ flex:1 }}>
              <div>{ventajaMarcasLocal ? "Con Ventaja de Marcas activada" : "Sin ventaja de marcas"}</div>
              <div style={{ fontSize:11, fontWeight:400, opacity:0.75, marginTop:2 }}>1 marca por cada 3 HC · jugadores con HC diferente se equilibran</div>
            </div>
          </button>
          {ventajaMarcasLocal && sel.size >= 1 && (
            <div style={{ marginTop:10 }}>
              {dir.filter(p => sel.has(p.id)).slice().sort((a,b) => a.name.localeCompare(b.name)).map(p => {
                const hcEf9 = nHoles <= 9 ? Math.ceil((p.hc ?? 0) / 2) : (p.hc ?? 0);
                const mv = marcasVentajaPorHC(hcEf9);
                return (
                  <div key={p.id} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"6px 0", borderBottom:`1px solid ${D.border}`, fontSize:12 }}>
                    <span style={{ color:D.text, fontWeight:600 }}>{p.name}</span>
                    <span style={{ color:D.textSub }}>HC {hcEf9}{nHoles<=9?` (de ${p.hc})`:""}  </span>
                    <span style={{ color:mv>0?D.gold:D.textDim, fontWeight:700, minWidth:60, textAlign:"right" }}>
                      {mv > 0 ? `⭐×${mv} ventaja` : "— sin ventaja"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </Card>
        {gruposAdmin.length > 0 && (
          <Card>
            <SLabel>👥 Filtrar por grupo</SLabel>
            <div style={{ display:"flex", flexWrap:"wrap", gap:6 }}>
              <button onClick={() => { setGrupoFiltroAdmin(null); setSel(new Set()); }}
                style={{ padding:"8px 12px", border:`1px solid ${!grupoFiltroAdmin?D.gold:D.border}`, borderRadius:10, background:!grupoFiltroAdmin?`${D.gold}22`:"transparent", color:!grupoFiltroAdmin?D.gold:D.textSub, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                Todos
              </button>
              {gruposAdmin.map(g => (
                <button key={g._key} onClick={() => { setGrupoFiltroAdmin(g); setSel(new Set()); }}
                  style={{ padding:"8px 12px", border:`1px solid ${grupoFiltroAdmin?._key===g._key?D.gold:D.border}`, borderRadius:10, background:grupoFiltroAdmin?._key===g._key?`${D.gold}22`:"transparent", color:grupoFiltroAdmin?._key===g._key?D.gold:D.text, fontSize:12, fontWeight:700, cursor:"pointer" }}>
                  {g.nombre}
                </button>
              ))}
            </div>
            {grupoFiltroAdmin && (
              <div style={{ fontSize:11, color:D.textSub, marginTop:8 }}>
                Mostrando {(() => {
                  const memberNums = new Set(Object.entries(grupoFiltroAdmin.miembros||{}).filter(([,m])=>m.estado==="activo"||m.estado==null).map(([id])=>parseInt(String(id).replace(/\D/g,""),10)).filter(n=>!isNaN(n)));
                  return dir.filter(p=>{ const pNum=parseInt(String(p.id||"").replace(/\D/g,""),10); return !isNaN(pNum)&&memberNums.has(pNum); }).length;
                })()} miembros activos de {grupoFiltroAdmin.nombre}
              </div>
            )}
          </Card>
        )}
        <Card>
          <SLabel>¿Quién juega hoy?</SLabel>
          <div style={{ fontSize:12, color:n<2?D.textSub:D.gold, marginBottom:10, fontWeight:600 }}>
            {n===0?"Selecciona los jugadores":n===1?"1 seleccionado - necesitas al menos 2":`${n} jugadores seleccionados ✓`}
          </div>
          {n>=2 && (
            <div style={{ fontSize:12, color:D.textSub, padding:"8px 12px", background:D.surface, borderRadius:10, marginBottom:12, border:`1px solid ${D.border}` }}>
              🏆 Premio <span style={{ color:D.gold, fontWeight:700 }}>{"$"+String(pot)}</span> · {n>=10?`1er ${"$"+String(Math.round(pot*0.6))} (60%) · 2do ${"$"+String(Math.round(pot*0.4))} (40%)`:"Todo para el 1er lugar"}
            </div>
          )}
          {(() => {
            const dirFiltradoAdmin = grupoFiltroAdmin
              ? (() => {
                  const memberNums = new Set(
                    Object.entries(grupoFiltroAdmin.miembros || {})
                      .filter(([,m]) => m.estado === "activo" || m.estado == null)
                      .map(([id]) => parseInt(String(id).replace(/\D/g,""), 10))
                      .filter(n => !isNaN(n))
                  );
                  return dir.filter(p => { const pNum = parseInt(String(p.id||"").replace(/\D/g,""), 10); return !isNaN(pNum) && memberNums.has(pNum); });
                })()
              : dir;
            return dirFiltradoAdmin.slice().sort((a,b)=>a.name.localeCompare(b.name)).map((p, idx) => (
              <div key={p.id} onClick={() => toggleSel(p.id)} style={{ display:"flex", alignItems:"center", gap:10, padding:"10px 0", borderBottom:idx<dirFiltradoAdmin.length-1?`1px solid ${D.border}`:"none", cursor:"pointer", userSelect:"none" }}>
                <div style={{ width:22,height:22,borderRadius:6,border:`2px solid ${sel.has(p.id)?D.gold:D.border}`,background:sel.has(p.id)?D.goldDim:"transparent",color:D.gold,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:700,flexShrink:0 }}>
                  {sel.has(p.id)?"✓":""}
                </div>
                <Avatar name={p.name} id={p.id} size={32} />
                <div style={{ flex:1, fontSize:14, fontWeight:600 }}>{p.name}</div>
                <div style={{ fontSize:12, color:D.gold }}>HC {nHoles<=9?Math.ceil(p.hc/2):p.hc}{nHoles<=9?" (de "+p.hc+")":""}</div>
              </div>
            ));
          })()}
        </Card>
        {n>=2 && (
          <Card>
            <SLabel>🎮 Opciones por jugador</SLabel>
            <div style={{ display:"flex", gap:4, marginBottom:10, paddingBottom:8, borderBottom:`1px solid ${D.border}` }}>
              <div style={{ flex:1 }}></div>
              {["Score","Marcas","Tarjetas"].map(o => <div key={o} style={{ width:56,textAlign:"center",fontSize:10,color:D.gold,fontWeight:700 }}>{o}</div>)}
            </div>
            {dir.filter(p=>sel.has(p.id)).slice().sort((a,b)=>a.name.localeCompare(b.name)).map(p => {
              const opts = playerOpts[p.id] || {score:true,marcas:true,tarjetas:true};
              const toggle = (key) => setPlayerOpts(prev=>({...prev,[p.id]:{...opts,[key]:!opts[key]}}));
              return (
                <div key={p.id} style={{ display:"flex", alignItems:"center", gap:4, padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                  <div style={{ flex:1, display:"flex", alignItems:"center", gap:8 }}>
                    <Avatar name={p.name} id={p.id} size={24} />
                    <span style={{ fontSize:13, fontWeight:600 }}>{p.name}</span>
                  </div>
                  {["score","marcas","tarjetas"].map(key => (
                    <div key={key} onClick={() => toggle(key)} style={{ width:56, display:"flex", justifyContent:"center" }}>
                      <div style={{ width:26,height:26,borderRadius:6,border:`2px solid ${opts[key]!==false?D.gold:D.border}`,background:opts[key]!==false?D.goldDim:"transparent",color:D.gold,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:700,cursor:"pointer" }}>
                        {opts[key]!==false?"✓":""}
                      </div>
                    </div>
                  ))}
                </div>
              );
            })}
          </Card>
        )}
        <Card>
          <SLabel>📝 Nombre de la ronda (opcional)</SLabel>
          <input
            value={nombreRonda}
            onChange={e => setNombreRonda(e.target.value)}
            placeholder={`Ronda ${new Date().getDate().toString().padStart(2,'0')}/${(new Date().getMonth()+1).toString().padStart(2,'0')}`}
            style={{ width:"100%", padding:"10px 12px", border:`1px solid ${D.border}`, borderRadius:10, background:D.surface, color:D.text, fontSize:14, boxSizing:"border-box" }}
          />
          <div style={{ fontSize:11, color:D.textSub, marginTop:6 }}>Ej: "Torneo Navidad", "Ronda 16/06"</div>
        </Card>

        <Btn onClick={startGame} disabled={n<2}>Comenzar ronda</Btn>
        <Btn outline onClick={() => setScreen("dir")} style={{ marginTop:8 }}>Volver</Btn>
      </div>
    </div>
  );

  // ── SCORE ──
  if (screen==="score") return (
    <div style={appSt}>
      <div style={{ height:3, background:D.border }}>
        <div style={{ height:"100%", width:`${Math.round(((() => { const hi = torneoConfig?.hoyoSalida?torneoConfig.hoyoSalida-1:0; const tot = pars.length||nHoles; return ((hole-hi+tot)%tot+1)/nHoles; })()*100))}%`, background:`linear-gradient(90deg,${D.gold},${D.goldLight})`, transition:"width 0.3s" }} />
      </div>
      <div style={{ background:D.surface, borderBottom:`1px solid ${D.border}`, padding:"12px 16px", display:"flex", alignItems:"center", justifyContent:"space-between", marginBottom:12 }}>
        {(() => {
          const hoyoIni = torneoConfig?.hoyoSalida ? torneoConfig.hoyoSalida - 1 : 0;
          const totalH = pars.length || nHoles;
          const hoyoFin = (hoyoIni + nHoles - 1) % totalH;
          const esUltimo = hole === hoyoFin;
          const esPrimero = hole === hoyoIni;
          return (<>
            <button onClick={prevHole} disabled={esPrimero} style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:"transparent",color:D.text,cursor:"pointer",fontSize:20,opacity:esPrimero?0.3:1 }}>{"<"}</button>
            <div style={{ textAlign:"center" }}>
              <div style={{ fontSize:11, color:D.textSub, letterSpacing:1, textTransform:"uppercase" }}>{CAMPOS[campo]?.nombre||"Campo"}</div>
              <div style={{ fontSize:22, fontWeight:900 }}>Hoyo {hole+1}{hole===hoyoIni&&(torneoConfig?.hoyoSalida||1)>1?" ⭐":""}</div>
              <div style={{ fontSize:12, color:D.gold, fontWeight:700, letterSpacing:1 }}>PAR {par}</div>
            </div>
            <div style={{ display:"flex", flexDirection:"column", alignItems:"flex-end", gap:4 }}>
              {!esUltimo
                ? <button onClick={nextHole} style={{ padding:"7px 14px", border:`1px solid ${D.gold}`, borderRadius:20, background:D.goldDim, color:D.gold, fontSize:12, fontWeight:700, cursor:"pointer" }}>Siguiente</button>
                : <div style={{ width:80 }} />
              }
              {torneoConfig
                ? <button onClick={() => onExit()} style={{ padding:"4px 10px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:10, cursor:"pointer" }}>Salir</button>
                : rondaId && <button onClick={shareRonda} style={{ padding:"4px 10px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:10, cursor:"pointer" }}>Compartir</button>
              }
            </div>
          </>);
        })()}
      </div>
      {shareMsg && <div style={{ margin:"0 12px 10px", padding:"8px 12px", background:D.greenBg, border:`1px solid ${D.success}`, borderRadius:10, color:D.success, fontSize:12, textAlign:"center", fontWeight:600 }}>{shareMsg}</div>}

      {dobleparEmpate && (
        <div style={{ margin:"0 12px 10px", padding:"14px", background:"#FFF3CD", border:`2px solid #C87A30`, borderRadius:12 }}>
          <div style={{ fontSize:13, fontWeight:700, color:"#8A4A00", marginBottom:8 }}>
            🔻 Empate en Peor score en el hoyo {dobleparEmpate.hoyo + 1}
          </div>
          <div style={{ fontSize:12, color:"#8A4A00", marginBottom:10 }}>
            ¿Quién tiró al último?
          </div>
          <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
            {dobleparEmpate.candidatos.map(pi => (
              <button key={pi} onClick={() => {
                const newTarjetas = { ...tarjetas, doblepar: pi, doblepar_hole: dobleparEmpate.hoyo };
                setTarjetas(newTarjetas);
                updateGame({ ...getState(), tarjetas: newTarjetas });
                setDobleparEmpate(null);
              }} style={{ display:"flex", alignItems:"center", gap:6, padding:"8px 14px", border:`1px solid #C87A30`, borderRadius:20, background:"#FFF", color:"#8A4A00", fontSize:13, fontWeight:700, cursor:"pointer" }}>
                <Avatar name={players[pi].name} id={players[pi].id} size={22} />
                {players[pi].name}
              </button>
            ))}
          </div>
        </div>
      )}
      <div style={{ padding:"0 12px" }}>
        {getGreenCoord(campo, hole) && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"12px 14px", marginBottom:12, textAlign:"center" }}>
            {distGreen !== null ? (
              <div onClick={medirDistancia} style={{ cursor:"pointer" }}>
                {distWaypoint && (
                  <div style={{ marginBottom:10, paddingBottom:10, borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:10, fontWeight:700, color:D.textSub, textTransform:"uppercase", letterSpacing:2, marginBottom:2 }}>📍 A {distWaypoint.label}</div>
                    <div style={{ fontSize:22, fontWeight:900, color:D.text }}>{distWaypoint.yards} <span style={{ fontSize:12, color:D.textSub, fontWeight:600 }}>yds</span></div>
                  </div>
                )}
                <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:2, marginBottom:4 }}>📍 Distancia al green</div>
                <div style={{ fontSize:32, fontWeight:900, color:D.text }}>{distGreen} <span style={{ fontSize:14, color:D.textSub, fontWeight:600 }}>yds</span></div>
                <div style={{ fontSize:10, color:D.textDim, marginTop:2 }}>Toca para actualizar</div>
              </div>
            ) : (
              <button onClick={medirDistancia} disabled={gpsLoading} style={{ width:"100%", padding:"10px", border:`1px solid ${D.gold}`, borderRadius:10, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                {gpsLoading ? "📍 Midiendo..." : "📍 Medir distancia al green"}
              </button>
            )}
            {gpsError && <div style={{ fontSize:11, color:D.danger, marginTop:8 }}>{gpsError}</div>}
          </div>
        )}
        {hole > 0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, borderRadius:12, padding:"10px 14px", marginBottom:12 }}>
            <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:2, marginBottom:8 }}>🏌️ Orden de salida</div>
            <div style={{ display:"flex", gap:6, flexWrap:"wrap" }}>
              {calcOrden(players,scores,pars,hole).map((pi,pos) => (
                <div key={pi} style={{ display:"flex", alignItems:"center", gap:6, padding:"5px 10px", border:`1px solid ${pos===0?D.gold:D.border}`, borderRadius:20, background:pos===0?D.goldDim:"transparent" }}>
                  <span style={{ fontSize:11, fontWeight:700, color:pos===0?D.gold:D.textSub }}>{pos+1}°</span>
                  <Avatar name={players[pi].name} id={players[pi].id} size={18} />
                  <span style={{ fontSize:12, fontWeight:600, color:pos===0?D.gold:D.text }}>{players[pi].name}</span>
                </div>
              ))}
            </div>
          </div>
        )}
        <TabBar tabs={[{key:"score",label:"📊 Score"},{key:"marcas",label:"⭐ Marcas"},{key:"tarjetas",label:"🃏 Tarjetas"},{key:"tabla",label:"📋 Tabla"},{key:"jugadores",label:"👥 Jugadores"}]} active={tab} onChange={setTab} />

        {tab==="score" && (
          <Card>
            {(hole>0 ? calcOrden(players,scores,pars,hole).map(i=>({...players[i],origIdx:i})) : players.map((p,i)=>({...p,origIdx:i}))).map((pl,pos) => {
              const i = pl.origIdx;
              const rawScore = scores[i]?.[hole];
              const hasScore = rawScore !== null && rawScore !== undefined;
              const disp = hasScore ? rawScore : null;
              const dispShow = hasScore ? rawScore : pars[hole];
              const b = dispShow && par ? getBadge(dispShow, par) : null;
              return (
                <div key={pl.id} style={{ display:"flex", alignItems:"center", gap:10, padding:"11px 0", borderBottom:pos<players.length-1?`1px solid ${D.border}`:"none" }}>
                  <Avatar name={pl.name} id={pl.id} size={30} />
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:600 }}>{pl.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>HC {nHoles<=9?Math.ceil(pl.hc/2):pl.hc}</div>
                  </div>
                  {hasScore && b && <span style={{ fontSize:10, padding:"3px 8px", borderRadius:8, fontWeight:700, background:b.bg, color:b.fg, marginRight:4 }}>{b.label}</span>}
                  <div style={{ display:"flex", alignItems:"center", gap:10 }}>
                    <button onClick={() => changeScore(i,-1)} style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.border}`,background:D.surface,color:D.text,cursor:"pointer",fontSize:22,display:"flex",alignItems:"center",justifyContent:"center" }}>-</button>
                    <div style={{ width:34, textAlign:"center", fontSize:20, fontWeight:900, color:hasScore?D.text:D.textDim }}>
                      {hasScore ? disp : "--"}
                    </div>
                    <button onClick={() => changeScore(i,1)} style={{ width:36,height:36,borderRadius:"50%",border:`1px solid ${D.gold}`,background:D.goldDim,color:D.gold,cursor:"pointer",fontSize:22,display:"flex",alignItems:"center",justifyContent:"center" }}>+</button>
                  </div>
                </div>
              );
            })}
          </Card>
        )}

        {tab==="marcas" && marcas[hole] && (
          <div>
            <Card>
              <SLabel>Marcas por jugador</SLabel>
              {players.map((pl, pi) => {
                if (pl.opts?.marcas === false) return null;
                return (
                <div key={pl.id} style={{ marginBottom:12, paddingBottom:12, borderBottom:pi<players.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:10 }}>
                    <Avatar name={pl.name} id={pl.id} size={26} />
                    <div style={{ fontSize:13, fontWeight:600, flex:1 }}>{pl.name}</div>
                    {marcasPtsHole(pi)>0 && <div style={{ fontSize:12, fontWeight:700, color:D.gold, background:D.goldDim, padding:"2px 10px", borderRadius:10 }}>{marcasPtsHole(pi)} pts</div>}
                  </div>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
                    {MARCAS_MULTI.map(m => {
                      const cs = scores[pi][hole]===null?pars[hole]:scores[pi][hole];
                      const cp = pars[hole], diff=cs-cp, bogey=diff>=1;
                      const hasTP = tarjetas["threeput"]===pi && tarjetas["threeput_hole"]===hole;
                      const p3 = cp===3 && (m.key==="holeinone"||m.key==="birdie"||m.key==="eagle");
                      const p4 = cp===4 && (m.key==="eagle"||m.key==="birdie");
                      const p5 = cp===5 && (m.key==="eagle"||m.key==="birdie");
                      const isAuto = p3||p4||p5;
                      const isBogeyLock = bogey && (m.key==="sandy"||m.key==="holeout");
                      const isTPLock = hasTP && m.key==="sandy";
                      const isLocked = isAuto||isBogeyLock||isTPLock;
                      const lockReason = isTPLock?"3putt":isBogeyLock?"Bogey+":isAuto?"auto":null;
                      const isActive = marcas[hole].multi[pi][m.key];
                      return (
                        <div key={m.key} onClick={() => { if (!isLocked) toggleMultiMarca(pi,m.key); }}
                          style={{ display:"flex", alignItems:"center", gap:6, padding:"7px 12px", border:`1px solid ${isActive?D.gold:D.border}`, borderRadius:20, background:isActive?D.goldDim:"transparent", color:isActive?D.gold:isLocked?D.textDim:D.textSub, fontSize:12, fontWeight:600, cursor:isLocked?"default":"pointer", userSelect:"none", opacity:isLocked?0.4:1 }}>
                          {m.label} <span style={{ opacity:0.6 }}>({m.pts})</span>
                          {lockReason && <span style={{ fontSize:9, opacity:0.6 }}>🔒{lockReason}</span>}
                        </div>
                      );
                    })}
                  </div>
                </div>
                );
              })}
            </Card>
            <Card>
              <SLabel>Marcas exclusivas</SLabel>
              {pars[hole]===3 && (
                <div style={{ marginBottom:16 }}>
                  <div style={{ fontSize:13, fontWeight:700, marginBottom:8 }}>📍 O'Yes <span style={{ fontSize:11, color:D.textSub, fontWeight:400 }}>-- más cerca 1er tiro · 1pt</span></div>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
                    {players.filter(pl=>pl.opts?.marcas!==false).map((pl) => { const pi=players.indexOf(pl); return <Pill key={pl.id} active={marcas[hole].oyes===pi} onClick={() => setExclusive("oyes",pi)}>{pl.name}</Pill>; })}
                    <Pill active={marcas[hole].oyes===null} onClick={() => setExclusive("oyes",null)}>Ninguno</Pill>
                  </div>
                </div>
              )}
              {pars[hole]>=4 && (
                <div>
                  <div style={{ fontSize:13, fontWeight:700, marginBottom:8 }}>🎯 Regulation <span style={{ fontSize:11, color:D.textSub, fontWeight:400 }}>-- más cerca {pars[hole]===4?"2do":"3er"} tiro · 1pt</span></div>
                  <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
                    {players.filter(pl=>pl.opts?.marcas!==false).map((pl) => { const pi=players.indexOf(pl); return <Pill key={pl.id} active={marcas[hole].regulation===pi} onClick={() => setExclusive("regulation",pi)}>{pl.name}</Pill>; })}
                    <Pill active={marcas[hole].regulation===null} onClick={() => setExclusive("regulation",null)}>Ninguno</Pill>
                  </div>
                </div>
              )}
            </Card>
          </div>
        )}

        {tab==="tarjetas" && (
          <Card>
            <SLabel>Tarjetas -- papa caliente 🃏</SLabel>
            <div style={{ fontSize:12, color:D.textSub, marginBottom:14 }}>Toca el nombre del jugador que cometió la falla.</div>
            {TARJETAS.map((tj, idx) => {
              const owner = tarjetas[tj.key];
              const ownerNames = Array.isArray(owner)
                ? owner.map(i => players[i]?.name).filter(Boolean).join(" · ")
                : (owner !== null && owner !== undefined ? players[owner]?.name : null);
              return (
                <div key={tj.key} style={{ marginBottom:14, paddingBottom:14, borderBottom:idx<TARJETAS.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:8 }}>
                    <div style={{ fontSize:13, fontWeight:700, flex:1 }}>{tj.label}</div>
                    {tj.auto && <div style={{ fontSize:10, padding:"2px 8px", borderRadius:10, background:D.goldDim, color:D.gold, fontWeight:700 }}>AUTO</div>}
                    {ownerNames ? <div style={{ fontSize:11, padding:"3px 10px", borderRadius:10, background:D.redBg, color:D.danger, fontWeight:700 }}>🃏 {ownerNames}</div> : <div style={{ fontSize:11, padding:"3px 10px", borderRadius:10, background:D.surface, color:D.textDim }}>Sin dueño</div>}
                  </div>
                  {tj.auto ? (
                    <div style={{ fontSize:11, color:D.textSub, fontStyle:"italic" }}>
                      {tj.key === "peorscore" ? "Se asigna automáticamente · Peor score neto acumulado (bruto - HC)" : "Se asigna automáticamente · Doble par o peor en el hoyo · En empate el admin elige quién tiró al último."}
                    </div>
                  ) : (
                    <div>
                      {tj.key === "anaconda" && <div style={{ fontSize:11, color:"#8A3A0A", fontStyle:"italic", marginBottom:6 }}>🌐 Paga castigo a TODOS los participantes del torneo · 4+ putts en el hoyo</div>}
                      {tj.key === "sapo" && <div style={{ fontSize:11, color:"#0A4A8A", fontStyle:"italic", marginBottom:6 }}>⚡ Se asigna automáticamente cuando el mismo jugador cae al agua dos veces consecutivas · Paga a todos en el grupo</div>}
                      {tj.key === "water" ? (
                        <div>
                          <div style={{ fontSize:11, color:D.textSub, fontStyle:"italic", marginBottom:8 }}>
                            Toca <strong>+💧</strong> cada vez que alguien cae al agua — la tarjeta pasa a ese jugador. Si el mismo jugador que ya tiene WATER vuelve a caer → 🌊 AQUAMAN automático.
                          </div>
                          <div style={{ display:"flex", flexDirection:"column", gap:6 }}>
                            {players.filter(pl=>pl.opts?.tarjetas!==false).map((pl) => {
                              const pi = players.indexOf(pl);
                              const tieneWater = tarjetas.water === pi;
                              const tieneAquaman = tarjetas["sapo"] === pi;
                              return (
                                <div key={pl.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"6px 10px", border:`1px solid ${tieneWater?"#0077cc":D.border}`, borderRadius:12, background:tieneWater?"#E3F2FD":"transparent" }}>
                                  <Avatar name={pl.name} id={pl.id} size={22} />
                                  <div style={{ flex:1, fontSize:12, fontWeight:600, color:tieneWater?"#0077cc":D.text }}>
                                    {pl.name}
                                    {tieneWater && !tieneAquaman && <span style={{ marginLeft:6 }}>💧 WATER</span>}
                                    {tieneAquaman && <span style={{ marginLeft:6, color:D.danger }}>💧🌊 WATER + AQUAMAN</span>}
                                  </div>
                                  <button onClick={() => registrarAgua(pi)} style={{ padding:"5px 12px", border:`1px solid #0077cc`, borderRadius:8, background:"#E3F2FD", color:"#0077cc", fontSize:13, fontWeight:700, cursor:"pointer" }}>+💧</button>
                                </div>
                              );
                            })}
                          </div>
                          {owner !== null && (
                            <div style={{ marginTop:10, display:"flex", gap:8 }}>
                              <button onClick={quitarUltimaAgua} style={{ flex:1, padding:"7px", border:`1px solid ${D.border}`, borderRadius:8, background:"transparent", color:D.textSub, fontSize:12, cursor:"pointer" }}>↩ Deshacer último agua</button>
                            </div>
                          )}
                        </div>
                      ) : tj.key === "sapo" ? (
                        <div>
                          {owner !== null ? (
                            <div style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 12px", background:D.redBg, border:`1px solid ${D.danger}`, borderRadius:10 }}>
                              <span style={{ fontSize:18 }}>🌊</span>
                              <div style={{ flex:1 }}>
                                <div style={{ fontSize:13, fontWeight:700, color:D.danger }}>{players[owner]?.name}</div>
                                <div style={{ fontSize:11, color:D.textSub }}>Cayó al agua dos veces consecutivas</div>
                              </div>
                              <button onClick={() => { const nt={...tarjetas,sapo:null}; setTarjetas(nt); updateGame({...getState(),tarjetas:nt}); }} style={{ padding:"4px 8px", border:`1px solid ${D.border}`, borderRadius:6, background:"transparent", color:D.textSub, fontSize:11, cursor:"pointer" }}>✕</button>
                            </div>
                          ) : (
                            <div style={{ fontSize:11, color:D.textDim, fontStyle:"italic" }}>Sin dueño · Se asigna automáticamente cuando el mismo jugador cae al agua dos veces seguidas</div>
                          )}
                        </div>
                      ) : (
                      <div style={{ display:"flex", flexWrap:"wrap", gap:8 }}>
                        {players.filter(pl=>pl.opts?.tarjetas!==false).map((pl) => { const pi = players.indexOf(pl); return (
                          <div key={pl.id} onClick={() => assignTarjeta(tj.key,pi)} style={{ display:"flex", alignItems:"center", gap:6, padding:"6px 12px", border:`1px solid ${owner===pi?D.danger:D.border}`, borderRadius:20, background:owner===pi?D.redBg:"transparent", color:owner===pi?D.danger:D.textSub, fontSize:12, fontWeight:600, cursor:"pointer", userSelect:"none" }}>
                            <Avatar name={pl.name} id={pl.id} size={18} />{pl.name}
                          </div>
                        ); })}
                        {owner!==null && <Pill danger onClick={() => assignTarjeta(tj.key,null)}>✕ Quitar</Pill>}
                      </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
            <div style={{ marginTop:8, padding:"10px 12px", background:D.surface, borderRadius:10 }}>
              <div style={{ fontSize:10, color:D.gold, fontWeight:700, marginBottom:8, textTransform:"uppercase", letterSpacing:1 }}>Poseedores</div>
              {players.filter(pl=>pl.opts?.tarjetas!==false).map((pl) => {
                const pi = players.indexOf(pl);
                const mc = TARJETAS.filter(t => {
                  const o = tarjetas[t.key];
                  return Array.isArray(o) ? o.includes(pi) : o === pi;
                });
                return (
                  <div key={pl.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"5px 0", borderBottom:`1px solid ${D.border}` }}>
                    <Avatar name={pl.name} id={pl.id} size={22} />
                    <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{pl.name}</div>
                    {mc.length>0 ? <div style={{ fontSize:12, color:D.danger, fontWeight:700 }}>{mc.length} tarjeta{mc.length>1?"s":""}</div> : <div style={{ fontSize:12, color:D.textDim }}>--</div>}
                  </div>
                );
              })}
            </div>
          </Card>
        )}

        {tab==="tabla" && (pars.length === 0 || players.length === 0 ? (
          <Card><div style={{ textAlign:"center", color:D.textSub, padding:24 }}>No hay datos para mostrar</div></Card>
        ) : (() => {
          const fmtVs = (v) => v === null ? "-" : v === 0 ? "E" : v > 0 ? "+"+v : ""+v;
          const vsColor = (v) => v === null ? D.textDim : v < 0 ? D.success : v > 0 ? D.danger : D.text;
          const parTotal = pars.reduce((a,b)=>a+b,0);
          const tablaData = players.map((pl, pi) => {
            const rowScores = scores[pi];
            const jugados = toArr(rowScores).filter(s => s !== null && s !== undefined);
            const total = jugados.reduce((a,b)=>a+b,0);
            const parJugados = (rowScores||[]).reduce((sum,s,i) => s!==null&&s!==undefined ? sum+(pars[i]||0) : sum, 0);
            const vsPar = jugados.length > 0 ? total - parJugados : null;
            const hcEf = nHoles <= 9 ? Math.ceil(pl.hc / 2) : pl.hc;
            const vsParHC = vsPar !== null ? vsPar - hcEf : null;
            return { pl, pi, rowScores, total: jugados.length>0?total:null, vsPar, vsParHC };
          }).sort((a,b) => {
            if (a.vsParHC === null && b.vsParHC === null) return 0;
            if (a.vsParHC === null) return 1;
            if (b.vsParHC === null) return -1;
            return a.vsParHC - b.vsParHC;
          });
          return (
          <div style={{ overflowX:"auto", marginBottom:12 }}>
            <table style={{ borderCollapse:"collapse", width:"100%", fontSize:11, color:D.text }}>
              <thead>
                <tr style={{ background:D.surface }}>
                  <td style={{ padding:"8px 6px", fontWeight:700, color:D.gold, fontSize:10, textTransform:"uppercase", letterSpacing:1, position:"sticky", left:0, background:D.surface, borderBottom:`1px solid ${D.border}`, minWidth:70 }}>Jugador</td>
                  {pars.map((_,i) => <td key={i} style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:26, fontSize:10 }}>{i+1}</td>)}
                  <td style={{ padding:"6px 5px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:32, borderLeft:`1px solid ${D.border}` }}>TOT</td>
                  <td style={{ padding:"6px 4px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:28 }}>HC</td>
                  <td style={{ padding:"6px 5px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:36, borderLeft:`1px solid ${D.border}` }}>VS Par</td>
                  <td style={{ padding:"6px 5px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:42, borderLeft:`1px solid ${D.border}` }}>VS Par-HC</td>
                </tr>
                <tr>
                  <td style={{ padding:"4px 6px", fontSize:10, color:D.textDim, position:"sticky", left:0, background:D.card, borderBottom:`1px solid ${D.border}` }}>PAR</td>
                  {pars.map((p,i) => <td key={i} style={{ padding:"4px 3px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}` }}>{p}</td>)}
                  <td style={{ padding:"4px 5px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}>{parTotal}</td>
                  <td style={{ borderBottom:`1px solid ${D.border}` }}></td>
                  <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                  <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                </tr>
              </thead>
              <tbody>
                {tablaData.map(({ pl, pi, rowScores, total, vsPar, vsParHC }, pos) => {
                  const hcMostrar = nHoles <= 9 ? Math.ceil(pl.hc / 2) : pl.hc;
                  const vsParHCcorrecto = vsPar !== null ? vsPar - hcMostrar : null;
                  return (
                  <tr key={pl.id} style={{ borderBottom:`1px solid ${D.border}`, background:pos===0&&vsParHCcorrecto!==null?D.goldDim+"55":"transparent" }}>
                    <td style={{ padding:"7px 6px", position:"sticky", left:0, background:pos===0&&vsParHCcorrecto!==null?D.goldDim+"55":D.card, zIndex:1 }}>
                      <div style={{ display:"flex", alignItems:"center", gap:5 }}>
                        <span style={{ fontSize:10, fontWeight:700, color:pos===0?D.gold:D.textSub, minWidth:12 }}>{pos+1}</span>
                        <Avatar name={pl.name} id={pl.id} size={20} />
                        <span style={{ fontSize:11, fontWeight:600, whiteSpace:"nowrap" }}>{pl.name}</span>
                      </div>
                    </td>
                    {pars.map((par, hi) => {
                      const s = rowScores[hi];
                      return <td key={hi} style={{ textAlign:"center", padding:"3px 2px" }}><ScoreCell s={s??null} par={par} size={22} isSalida={!!torneoConfig?.hoyoSalida&&hi===(torneoConfig.hoyoSalida||1)-1} /></td>;
                    })}
                    <td style={{ textAlign:"center", padding:"5px 5px", fontWeight:700, fontSize:12, borderLeft:`1px solid ${D.border}` }}>{total??'--'}</td>
                    <td style={{ textAlign:"center", padding:"5px 4px", fontSize:11, color:D.textSub }}>
                      {hcMostrar}
                      {nHoles<=9 && pl.hc!==hcMostrar ? <span style={{fontSize:9,color:D.textDim}}> ({pl.hc})</span> : null}
                    </td>
                    <td style={{ textAlign:"center", padding:"5px 5px", fontWeight:700, fontSize:12, color:vsColor(vsPar), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsPar)}</td>
                    <td style={{ textAlign:"center", padding:"5px 5px", fontWeight:900, fontSize:12, color:vsColor(vsParHCcorrecto), borderLeft:`1px solid ${D.border}` }}>{fmtVs(vsParHCcorrecto)}</td>
                  </tr>
                  );
                })}
              </tbody>
            </table>
            <ScoreLegend />
          </div>
          );
        })())}

        {tab==="jugadores" && (
          <JugadoresPanel
            players={players} scores={scores} marcas={marcas}
            castigos={castigos} dir={dir}
            torneoConfig={torneoConfig}
            jugadoresPinOk={jugadoresPinOk}
            jugadoresPinInput={jugadoresPinInput} setJugadoresPinInput={setJugadoresPinInput}
            jugadoresPinError={jugadoresPinError} setJugadoresPinError={setJugadoresPinError}
            setJugadoresPinOk={setJugadoresPinOk}
            abandonandoIdx={abandonandoIdx} setAbandonandoIdx={setAbandonandoIdx}
            agregandoJugador={agregandoJugador} setAgregandoJugador={setAgregandoJugador}
            totalJugadoresTorneoAdmin={totalJugadoresTorneoAdmin} setTotalJugadoresTorneoAdmin={setTotalJugadoresTorneoAdmin}
            apuesta={apuesta} tarjetaVal={tarjetaVal}
            onEliminar={handleEliminarJugador}
            onAgregar={handleAgregarJugador}
            onToggleOpts={handleToggleOpts}
          />
        )}
        <Card>
          <SLabel>Marcador en vivo</SLabel>
          <div style={{ display:"flex", alignItems:"center", gap:8, padding:"4px 0 8px", borderBottom:`1px solid ${D.border}`, marginBottom:2 }}>
            <div style={{ width:20 }}></div>
            <div style={{ width:26 }}></div>
            <div style={{ flex:1 }}></div>
            <div style={{ width:36, textAlign:"center", fontSize:10, fontWeight:700, color:D.textSub }}>GOLP</div>
            <div style={{ width:28, textAlign:"center", fontSize:10, fontWeight:700, color:D.textSub }}>HC</div>
            <div style={{ width:40, textAlign:"center", fontSize:10, fontWeight:700, color:D.gold }}>NETO</div>
          </div>
          {players.map((p,i) => {
            const jugados = (toArr(scores[i])).filter(v => v !== null && v !== undefined);
            const bruto = jugados.length > 0 ? jugados.reduce((a,b)=>a+b,0) : null;
            const neto = bruto !== null ? bruto - hcEf(p.hc, nHoles) : null;
            return { name:p.name, id:p.id, bruto, hc:hcEf(p.hc, nHoles), hcReal:p.hc, neto };
          }).sort((a,b) => {
            if (a.neto === null && b.neto === null) return 0;
            if (a.neto === null) return 1;
            if (b.neto === null) return -1;
            return a.neto - b.neto;
          }).map((p,pos) => (
            <div key={p.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"8px 0", borderBottom:pos<players.length-1?`1px solid ${D.border}`:"none" }}>
              <div style={{ width:20, fontSize:12, color:pos===0&&p.neto!==null?D.gold:D.textSub, fontWeight:700 }}>{pos+1}</div>
              <Avatar name={p.id} id={p.id} size={26} />
              <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{p.name}</div>
              <div style={{ width:36, textAlign:"center", fontSize:13, fontWeight:700, color:D.text }}>{p.bruto??'--'}</div>
              <div style={{ width:28, textAlign:"center", fontSize:12, color:D.textSub }}>{p.hc}</div>
              <div style={{ width:40, textAlign:"center", fontSize:14, fontWeight:900, color:pos===0&&p.neto!==null?D.gold:D.text }}>{p.neto??'--'}</div>
            </div>
          ))}
        </Card>

        {rondaId && (
          <div style={{ textAlign:"center", marginBottom:8 }}>
            <button onClick={shareRonda} style={{ padding:"10px 24px", border:`1px solid ${D.gold}`, borderRadius:20, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>📤 Compartir ronda en vivo</button>
            {shareMsg && <div style={{ color:D.success, fontSize:12, marginTop:6, fontWeight:600 }}>{shareMsg}</div>}
            <div style={{ color:D.textSub, fontSize:11, marginTop:4 }}>Código: <span style={{ color:D.gold, fontWeight:700 }}>{rondaId}</span></div>
          </div>
        )}

        {hole===((torneoConfig?.hoyoSalida||1)-1+nHoles-1)%Math.max(nHoles,pars.length) && <Btn onClick={finish}>Ver resultados finales 🏆</Btn>}
      </div>
    </div>
  );

  // ── RESULTADOS ──
  if (screen==="res" && results) {
    const safeResults = results || {};
    const { nets=[], fi=[], si=[], pot=0, money=[], hcUpdates=[], marcasMoney=[], marcasPts=[], tarjetasMoney=[], tarjetasCount=[], fullScores=[], rawScores=[] } = safeResults;
    // Leer castigos de TODAS las fuentes
    const castigosLS = (() => { try { const s = localStorage.getItem("h19-castigos"); return s ? JSON.parse(s) : []; } catch(e) { return []; } })();
    const castigosSS = (() => { try { const s = sessionStorage.getItem("h19-castigos"); return s ? JSON.parse(s) : []; } catch(e) { return []; } })();
    const castigosWin = window._h19castigos || [];
    const castigosRonda = (() => { try { const s = localStorage.getItem("h19-ronda-activa"); if (!s) return []; const d = JSON.parse(s); return Array.isArray(d.abandonos) ? d.abandonos : []; } catch(e) { return []; } })();
    const castigosRes = castigosWin.length > 0 ? castigosWin
      : castigosSS.length > 0 ? castigosSS
      : castigosLS.length > 0 ? castigosLS
      : castigosRonda.length > 0 ? castigosRonda
      : (safeResults.castigos||[]).length > 0 ? safeResults.castigos
      : castigos;
    const totalTarjetaAbandonoPool = castigosRes.filter(c=>c.conCastigo).reduce((a,c)=>a+c.tarjetaPago,0);
    const gananciaXCastigo = players.length > 0 ? Math.round(totalTarjetaAbandonoPool / players.length) : 0;
    const totalCastigoPool = castigosRes.filter(c=>c.conCastigo).reduce((a,c)=>a+(c.scorePago+c.tarjetaPago),0);
    const ranked = players.map((p,i) => ({
      ...p, net:nets[i]??0, scoreMoney:money[i]??0, marcasMoney:marcasMoney[i]??0,
      tarjetasMoney:tarjetasMoney[i]??0,
      castigoMoney: gananciaXCastigo,
      total:(money[i]??0)+(marcasMoney[i]??0)+(tarjetasMoney[i]??0)+gananciaXCastigo,
      pts:marcasPts[i]??0, cards:tarjetasCount[i]??0, bruto:(fullScores[i]||[]).reduce((a,b)=>a+b,0)
    })).sort((a,b)=>a.net-b.net);
    const fn = fi.map(i=>players[i]?.name||"?").join(" · ");
    const fp = fi.length > 0 ? (money[fi[0]]??0) : 0;
    const nn = players.length;

    return (
      <div style={appSt}>
        {torneoConfig && (
          <div style={{ background:`linear-gradient(135deg,#1A5C24,#2E7D32)`, padding:"12px 16px", display:"flex", alignItems:"center", justifyContent:"space-between" }}>
            <div>
              <div style={{ fontSize:11, color:"#fff", opacity:0.8 }}>Torneo · {torneoConfig.nombre}</div>
              <div style={{ fontSize:13, fontWeight:700, color:"#fff" }}>Grupo finalizado: {grupoNombre || torneoConfig.grupoNombre}</div>
            </div>
            {torneoConfig.torneoId && <button onClick={() => window.open(`${window.location.origin}${window.location.pathname}?torneo=${torneoConfig.torneoId}`, "_blank")}
              style={{ padding:"8px 12px", border:"1px solid #fff", borderRadius:10, background:"transparent", color:"#fff", fontSize:12, fontWeight:700, cursor:"pointer" }}>
              🏆 Ver torneo global
            </button>}
          </div>
        )}
        <div style={{ background:`linear-gradient(135deg,#FDF8EE,#F5EDD0)`, borderBottom:`1px solid ${D.gold}44`, padding:"28px 16px", textAlign:"center", marginBottom:16 }}>
          <div style={{ fontSize:36, marginBottom:8 }}>🏆</div>
          <div style={{ fontSize:11, color:D.gold, letterSpacing:2, textTransform:"uppercase", marginBottom:6 }}>1er Lugar · Score</div>
          <div style={{ fontSize:24, fontWeight:900, color:D.text, marginBottom:4 }}>{fn}</div>
          <div style={{ fontSize:13, color:D.textSub, marginBottom:12 }}>{nets[fi[0]]} golpes netos{fi.length>1?" · Premio dividido":""}</div>
          <div style={{ fontSize:32, fontWeight:900, color:D.gold }}>+${fp}.00{fi.length>1?" c/u":""}</div>
        </div>
        {nn>=10 && fi.length===1 && si.length>0 && (
          <div style={{ background:D.surface, border:`1px solid ${D.border}`, margin:"0 12px 12px", borderRadius:16, padding:20, textAlign:"center" }}>
            <div style={{ fontSize:11, color:D.textSub, textTransform:"uppercase", letterSpacing:1, marginBottom:4 }}>🥈 2do Lugar</div>
            <div style={{ fontSize:20, fontWeight:700, marginBottom:4 }}>{si.map(i=>players[i].name).join(" · ")}</div>
            <div style={{ fontSize:22, fontWeight:700, color:D.gold }}>+${money[si[0]]}.00{si.length>1?" c/u":""}</div>
          </div>
        )}
        <div style={{ padding:"0 12px" }}>
          {/* Jugador que abandono - mostrar primero y siempre */}
          {castigosRes.length > 0 && castigosRes.map((c, i) => (
            <Card key={"abandono-top-"+i} style={{ border:`2px solid ${D.danger}`, marginBottom:8 }}>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:8, paddingBottom:8, borderBottom:`1px solid ${D.border}` }}>
                <div style={{ fontSize:24 }}>🚪</div>
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:15, fontWeight:700 }}>{c.name}</div>
                  <div style={{ fontSize:11, color:D.danger }}>Abandono{c.conCastigo ? " con castigo" : " sin castigo"}</div>
                </div>
                <div style={{ textAlign:"right" }}>
                  <div style={{ fontSize:22, fontWeight:900, color:D.danger }}>
                    {c.conCastigo ? "-$"+(c.scorePago+c.tarjetaPago) : "$0"}
                  </div>
                </div>
              </div>
              {c.conCastigo && (
                <div>
                  <div style={{ display:"flex", justifyContent:"space-between", padding:"6px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:12 }}>📊 Score (apuesta)</div>
                    <div style={{ fontSize:14, fontWeight:700, color:D.danger }}>-{"$"+c.scorePago}</div>
                  </div>
                  <div style={{ display:"flex", justifyContent:"space-between", padding:"6px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div style={{ fontSize:12 }}>{"🃏 Tarjeta abandono ($"+tarjetaVal+" x "+(c.totalJugadores?c.totalJugadores-1:players.length)+" jugadores)"}</div>
                    <div style={{ fontSize:14, fontWeight:700, color:D.danger }}>-{"$"+c.tarjetaPago}</div>
                  </div>
                  <div style={{ fontSize:11, color:D.textSub, paddingTop:6 }}>
                    {"Cada jugador activo recibe: +$"+gananciaXCastigo+" de tarjeta de abandono"}
                  </div>
                </div>
              )}
            </Card>
          ))}
          <div style={{ display:"flex", justifyContent:"space-between", alignItems:"center", marginBottom:10 }}>
            <div style={{ fontSize:10, fontWeight:700, color:D.gold, textTransform:"uppercase", letterSpacing:2 }}>Clasificación final</div>
            <button onClick={() => setShowTabla(s=>!s)} style={{ padding:"5px 12px", border:`1px solid ${showTabla?D.gold:D.border}`, borderRadius:20, background:showTabla?D.goldDim:"transparent", color:showTabla?D.gold:D.textSub, fontSize:11, fontWeight:700, cursor:"pointer" }}>
              {showTabla ? "📊 Desglose" : "📋 Tabla"}
            </button>
          </div>

          {showTabla && (() => {
            const parTotal = pars.reduce((a,b)=>a+b,0);
            const fmtVs = (v) => v === 0 ? "E" : v > 0 ? `+${v}` : `${v}`;
            const vsColor = (v) => v < 0 ? D.success : v > 0 ? D.danger : D.text;
            const resTabla = ranked.map(p => {
              const pi = players.findIndex(pl=>pl.id===p.id);
              const raw = (rawScores||fullScores)[pi];
              const jugados = raw.filter(s => s !== null && s !== undefined);
              const brutoReal = jugados.length > 0 ? jugados.reduce((a,b)=>a+b,0) : null;
              const parJugados = (raw||[]).reduce((sum,s,i) => s!==null&&s!==undefined ? sum+(pars[i]||0) : sum, 0);
              const vsPar = brutoReal !== null ? brutoReal - parJugados : null;
              const vsParHC = vsPar !== null ? vsPar - (nHoles<=9?Math.ceil(p.hc/2):p.hc) : null;
              return { ...p, pi, raw, brutoReal, vsPar, vsParHC };
            }).sort((a,b) => {
              if (a.vsParHC === null && b.vsParHC === null) return 0;
              if (a.vsParHC === null) return 1;
              if (b.vsParHC === null) return -1;
              return a.vsParHC - b.vsParHC;
            });
            return (
            <div style={{ overflowX:"auto", marginBottom:12 }}>
              <table style={{ borderCollapse:"collapse", width:"100%", fontSize:11, color:D.text }}>
                <thead>
                  <tr style={{ background:D.surface }}>
                    <td style={{ padding:"8px 6px", fontWeight:700, color:D.gold, fontSize:10, position:"sticky", left:0, background:D.surface, borderBottom:`1px solid ${D.border}`, minWidth:75 }}>#</td>
                    {pars.map((_,hi) => <td key={hi} style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:24, fontSize:10 }}>{hi+1}</td>)}
                    <td style={{ padding:"6px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:30, borderLeft:`1px solid ${D.border}` }}>TOT</td>
                    <td style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:D.textSub, borderBottom:`1px solid ${D.border}`, minWidth:24 }}>HC</td>
                    <td style={{ padding:"6px 4px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:34, borderLeft:`1px solid ${D.border}` }}>VS Par</td>
                    <td style={{ padding:"6px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:40, borderLeft:`1px solid ${D.border}` }}>VS Par-HC</td>
                    <td style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:30, borderLeft:`1px solid ${D.border}` }}>MK</td>
                    <td style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:"#1A5C24", borderBottom:`1px solid ${D.border}`, minWidth:38 }}>MK $</td>
                    <td style={{ padding:"6px 3px", textAlign:"center", fontWeight:700, color:D.danger, borderBottom:`1px solid ${D.border}`, minWidth:38, borderLeft:`1px solid ${D.border}` }}>TARJ $</td>
                    <td style={{ padding:"6px 4px", textAlign:"center", fontWeight:700, color:D.gold, borderBottom:`1px solid ${D.border}`, minWidth:48, borderLeft:`1px solid ${D.border}` }}>TOTAL $</td>
                  </tr>
                  <tr>
                    <td style={{ padding:"4px 6px", fontSize:10, color:D.textDim, position:"sticky", left:0, background:D.card, borderBottom:`1px solid ${D.border}` }}>PAR</td>
                    {pars.map((p,i) => <td key={i} style={{ padding:"4px 3px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}` }}>{p}</td>)}
                    <td style={{ padding:"4px 4px", textAlign:"center", fontSize:10, color:D.textSub, borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}>{parTotal}</td>
                    <td style={{ borderBottom:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                    <td style={{ borderBottom:`1px solid ${D.border}`, borderLeft:`1px solid ${D.border}` }}></td>
                  </tr>
                </thead>
                <tbody>
                  {resTabla.map((p, pos) => (
                    <tr key={p.id} style={{ borderBottom:`1px solid ${D.border}`, background:pos===0?D.goldDim:D.card }}>
                      <td style={{ padding:"7px 6px", position:"sticky", left:0, background:pos===0?D.goldDim:D.card, zIndex:1 }}>
                        <div style={{ display:"flex", alignItems:"center", gap:5 }}>
                          <span style={{ fontSize:11, fontWeight:700, color:pos===0?D.gold:D.textSub }}>{pos+1}</span>
                          <Avatar name={p.name} id={p.id} size={20} />
                          <span style={{ fontSize:10, fontWeight:600, whiteSpace:"nowrap" }}>{p.name}</span>
                        </div>
                      </td>
                      {p.raw.map((s,hi) => (
                        <td key={hi} style={{ textAlign:"center", padding:"3px 1px" }}><ScoreCell s={s??null} par={pars[hi]} size={20} isSalida={!!torneoConfig?.hoyoSalida&&hi===(torneoConfig.hoyoSalida||1)-1} /></td>
                      ))}
                      <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:11, borderLeft:`1px solid ${D.border}` }}>{p.brutoReal??'—'}</td>
                      <td style={{ textAlign:"center", padding:"5px 3px", fontSize:11, color:D.textSub }}>{nHoles<=9?Math.ceil(p.hc/2):p.hc}</td>
                      <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:700, fontSize:11, color:p.vsPar!==null?vsColor(p.vsPar):D.textDim, borderLeft:`1px solid ${D.border}` }}>{p.vsPar!==null?fmtVs(p.vsPar):'—'}</td>
                      <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:900, fontSize:12, color:p.vsParHC!==null?vsColor(p.vsParHC):D.textDim, borderLeft:`1px solid ${D.border}` }}>{p.vsParHC!==null?fmtVs(p.vsParHC):'—'}</td>
                      <td style={{ textAlign:"center", padding:"5px 3px", fontWeight:700, fontSize:11, color:"#1A5C24", borderLeft:`1px solid ${D.border}` }}>{p.pts}</td>
                      <td style={{ textAlign:"center", padding:"5px 3px", fontWeight:700, fontSize:11, color:fmtC(p.marcasMoney) }}>{fmt(p.marcasMoney)}</td>
                      <td style={{ textAlign:"center", padding:"5px 3px", fontWeight:700, fontSize:11, color:fmtC(p.tarjetasMoney), borderLeft:`1px solid ${D.border}` }}>{fmt(p.tarjetasMoney)}</td>
                      <td style={{ textAlign:"center", padding:"5px 4px", fontWeight:900, fontSize:12, color:fmtC(p.total), borderLeft:`1px solid ${D.border}` }}>{fmt(p.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ScoreLegend />
            </div>
            );
          })()}

          {!showTabla && ranked.map((p, pos) => (
            <Card key={p.id} style={{ borderColor:pos===0?`${D.gold}66`:D.border }}>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:12, paddingBottom:12, borderBottom:`1px solid ${D.border}` }}>
                <div style={{ width:26,height:26,borderRadius:"50%",background:pos===0?D.goldDim:D.surface,border:`1px solid ${pos===0?D.gold:D.border}`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,color:pos===0?D.gold:D.textSub }}>{pos+1}</div>
                <Avatar name={p.name} id={p.id} size={36} />
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:15, fontWeight:700 }}>{p.name}</div>
                  <div style={{ fontSize:11, color:D.textSub }}>HC {nHoles<=9?Math.ceil(p.hc/2):p.hc}{nHoles<=9?" (de "+p.hc+")":""} · {p.net} golpes netos</div>
                </div>
                <div style={{ textAlign:"right" }}>
                  <div style={{ fontSize:20, fontWeight:900, color:fmtC(p.total) }}>{fmt(p.total)}</div>
                  <div style={{ fontSize:10, color:D.textSub, textTransform:"uppercase", letterSpacing:1 }}>Total</div>
                </div>
              </div>
              {[
                {icon:"📊",label:"Score",sub:`${p.bruto} bruto · HC ${nHoles<=9?Math.ceil(p.hc/2):p.hc} · ${p.net} neto`,val:p.scoreMoney},
                {icon:"⭐",label:"Marcas",sub:`${p.pts}pts · $${marcaVal} por punto`,val:p.marcasMoney},
                {icon:"🃏",label:"Tarjetas",sub:`${p.cards} tarjeta${p.cards!==1?"s":""} · $${tarjetaVal} por tarjeta`,val:p.tarjetasMoney},
                ...(p.castigoMoney > 0 ? [{icon:"🚪",label:"Castigo abandono",sub:"Reparto del fondo de abandonos",val:p.castigoMoney}] : []),
              ].map((row, i, arr) => (
                <div key={row.label} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"8px 0", borderBottom:i<arr.length-1?`1px solid ${D.border}`:"none" }}>
                  <div>
                    <div style={{ fontSize:12, fontWeight:700, marginBottom:2 }}>{row.icon} {row.label}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>{row.sub}</div>
                  </div>
                  <div style={{ fontSize:15, fontWeight:700, color:fmtC(row.val) }}>{fmt(row.val)}</div>
                </div>
              ))}
            </Card>
          ))}

          {/* Jugadores que abandonaron */}
          {castigosRes.length > 0 && castigosRes.map((c, i) => (
            <Card key={"abandono-"+i} style={{ borderColor:`${D.danger}66`, border:`1px solid ${D.danger}44` }}>
              <div style={{ display:"flex", alignItems:"center", gap:10, marginBottom:8, paddingBottom:8, borderBottom:`1px solid ${D.border}` }}>
                <div style={{ width:26,height:26,borderRadius:"50%",background:D.redBg,border:`1px solid ${D.danger}44`,display:"flex",alignItems:"center",justifyContent:"center",fontSize:13,fontWeight:900,color:D.danger }}>🚪</div>
                <div style={{ flex:1 }}>
                  <div style={{ fontSize:15, fontWeight:700 }}>{c.name}</div>
                  <div style={{ fontSize:11, color:D.danger }}>Abandono{c.conCastigo ? " con castigo" : " sin castigo"}</div>
                </div>
                <div style={{ textAlign:"right" }}>
                  <div style={{ fontSize:20, fontWeight:900, color:c.conCastigo?D.danger:D.textSub }}>
                    {c.conCastigo ? "-$"+(c.scorePago+c.tarjetaPago) : "$0"}
                  </div>
                  <div style={{ fontSize:11, color:D.textSub }}>TOTAL</div>
                </div>
              </div>
              {c.conCastigo && (
                <div>
                  <div style={{ display:"flex", justifyContent:"space-between", padding:"6px 0", borderBottom:`1px solid ${D.border}` }}>
                    <div><div style={{ fontSize:12, fontWeight:700 }}>📊 Score</div><div style={{ fontSize:11, color:D.textSub }}>Apuesta de la ronda</div></div>
                    <div style={{ fontSize:15, fontWeight:700, color:D.danger }}>-{"$"+String(c.scorePago)}</div>
                  </div>
                  <div style={{ display:"flex", justifyContent:"space-between", padding:"6px 0" }}>
                    <div><div style={{ fontSize:12, fontWeight:700 }}>🃏 Tarjeta abandono</div><div style={{ fontSize:11, color:D.textSub }}>{"$"+String(tarjetaVal)} a cada uno de los {players.length} jugadores activos</div></div>
                    <div style={{ fontSize:15, fontWeight:700, color:D.danger }}>-{"$"+String(c.tarjetaPago)}</div>
                  </div>
                </div>
              )}
            </Card>
          ))}

          <Card>
            <SLabel>Resumen de marcas</SLabel>
            {players.map((pl, pi) => {
              const myMarcas = [];
              // Marcas de ventaja por HC (si las hay)
              const mv = pl.marcasVentaja ?? 0;
              for (let i = 0; i < mv; i++) myMarcas.push({ hoyo: 0, label: "⭐ Ventaja HC", pts: 1 });
              marcas.forEach((hd, hi) => {
                if (!hd) return;
                const multi = Array.isArray(hd.multi) ? hd.multi : Object.values(hd.multi||{});
                MARCAS_MULTI.forEach(m => { if (multi[pi]?.[m.key]) myMarcas.push({hoyo:hi+1,label:m.label,pts:m.pts}); });
                if (hd.oyes===pi) myMarcas.push({hoyo:hi+1,label:"📍 O'Yes",pts:1});
                if (hd.regulation===pi) myMarcas.push({hoyo:hi+1,label:"🎯 Regulation",pts:1});
              });
              return (
                <div key={pl.id} style={{ padding:"10px 0", borderBottom:pi<players.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ display:"flex", alignItems:"center", gap:8, marginBottom:myMarcas.length>0?8:0 }}>
                    <Avatar name={pl.name} id={pl.id} size={28} />
                    <div style={{ flex:1, fontSize:13, fontWeight:600 }}>{pl.name}</div>
                    <div style={{ fontSize:12, color:D.textSub, marginRight:8 }}>{marcasPts[pi]} pts</div>
                    <div style={{ fontSize:13, fontWeight:700, color:fmtC(marcasMoney[pi]) }}>{fmt(marcasMoney[pi])}</div>
                  </div>
                  {myMarcas.length>0 ? (
                    <div style={{ paddingLeft:36, display:"flex", flexWrap:"wrap", gap:6 }}>
                      {myMarcas.map((m,i) => (
                        <div key={i} style={{ display:"flex", alignItems:"center", gap:4, padding:"3px 8px", background:D.surface, border:`1px solid ${m.hoyo===0?D.gold:D.border}`, borderRadius:12, fontSize:11 }}>
                          <span>{m.label}</span>{m.hoyo>0&&<span style={{ color:D.textSub }}>H{m.hoyo}</span>}<span style={{ color:D.gold, fontWeight:700 }}>+{m.pts}pt</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <div style={{ paddingLeft:36, fontSize:11, color:D.textDim }}>Sin marcas</div>
                  )}
                </div>
              );
            })}
          </Card>

          <Card>
            <SLabel>Resumen de tarjetas</SLabel>
            {TARJETAS.map((tj, idx) => {
              const owner = tarjetas[tj.key];
              const ownerArr = Array.isArray(owner) ? owner : (owner !== null && owner !== undefined ? [owner] : []);
              return (
                <div key={tj.key} style={{ display:"flex", alignItems:"center", gap:8, padding:"7px 0", borderBottom:idx<TARJETAS.length-1?`1px solid ${D.border}`:"none" }}>
                  <div style={{ flex:1, fontSize:13 }}>{tj.label}</div>
                  {ownerArr.length > 0 ? (
                    <div style={{ display:"flex", alignItems:"center", gap:4 }}>
                      {ownerArr.map(oi => players[oi] ? (
                        <div key={oi} style={{ display:"flex", alignItems:"center", gap:4 }}>
                          <Avatar name={players[oi].name} id={players[oi].id} size={22} />
                          <div style={{ fontSize:13, fontWeight:700, color:D.danger }}>{players[oi].name}</div>
                        </div>
                      ) : null)}
                    </div>
                  ) : (
                    <div style={{ fontSize:12, color:D.textDim }}>Sin dueño</div>
                  )}
                </div>
              );
            })}
          </Card>

          <Card>
            <SLabel>Ajuste de handicaps</SLabel>
            {hcUpdates.map((u, i) => {
              const up=u.delta>0, dn=u.delta<0;
              return (
                <div key={u.id} style={{ display:"flex", alignItems:"center", gap:8, padding:"9px 0", borderBottom:i<hcUpdates.length-1?`1px solid ${D.border}`:"none" }}>
                  <Avatar name={u.name} id={u.id} size={30} />
                  <div style={{ flex:1 }}>
                    <div style={{ fontSize:13, fontWeight:600 }}>{u.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>HC {u.before}</div>
                  </div>
                  <div style={{ fontSize:12, padding:"3px 10px", borderRadius:10, fontWeight:700, background:up?D.redBg:dn?D.greenBg:D.surface, color:up?D.danger:dn?D.success:D.textSub, border:`1px solid ${up?D.danger+"44":dn?D.success+"44":D.border}` }}>
                    {up?`+${u.delta} -> HC ${u.after}`:dn?`${u.delta} -> HC ${u.after}`:"Sin cambio"}
                  </div>
                </div>
              );
            })}
          </Card>

          <Card>
            <SLabel>Resumen de apuesta</SLabel>
            {[
              ["Apuesta score por jugador", `$${apuesta}.00`],
              ["Jugadores", nn],
              ["Pozo score total", `$${pot}.00`],
              ...(nn>=10&&fi.length===1?[["1er lugar (60%)",`$${Math.round(pot*0.6)}.00`],["2do lugar (40%)",`$${Math.round(pot*0.4)}.00`]]:[["1er lugar (100%)",`$${pot}.00`]]),
              ["Premio 1er lugar c/u", `$${fp}.00`],
              ["Marcas", `$${marcaVal} por punto`],
              ["Tarjetas", `$${tarjetaVal} por tarjeta`],
            ].map(([k,v], i) => (
              <div key={i} style={{ display:"flex", justifyContent:"space-between", fontSize:13, padding:"5px 0", borderBottom:`1px solid ${D.border}` }}>
                <span style={{ color:D.textSub }}>{k}</span>
                <span style={{ fontWeight:700, color:D.gold }}>{v}</span>
              </div>
            ))}
          </Card>

          {/* Castigos por abandono */}
          {castigosRes.length > 0 && (
            <Card>
              <SLabel>🚪 Abandonos</SLabel>
              {castigosRes.map((c, i) => (
                <div key={i} style={{ display:"flex", justifyContent:"space-between", alignItems:"center", padding:"8px 0", borderBottom:i<castigosRes.length-1?`1px solid ${D.border}`:"none" }}>
                  <div>
                    <div style={{ fontSize:13, fontWeight:600 }}>{c.name}</div>
                    <div style={{ fontSize:11, color:D.textSub }}>
                      {c.conCastigo ? "Score $" + c.scorePago + " + Tarjeta $" + c.tarjetaPago + " a cada uno" : "Sin castigo"}
                    </div>
                  </div>
                  <div style={{ fontSize:14, fontWeight:900, color:c.conCastigo?D.danger:D.textSub }}>
                    {c.conCastigo ? "-$" + (c.scorePago + c.tarjetaPago) : "Sin cargo"}
                  </div>
                </div>
              ))}
              {castigosRes.some(c=>c.conCastigo) && (
                <div style={{ fontSize:11, color:D.textSub, marginTop:8, textAlign:"center", paddingTop:8, borderTop:`1px solid ${D.border}` }}>
                  {"Cada jugador activo recibe $" + castigosRes.filter(c=>c.conCastigo).reduce((a,c)=>a+c.scorePago/players.length + c.tarjetaVal,0).toFixed(0) + " del fondo de abandonos"}
                </div>
              )}
            </Card>
          )}

          {/* Comprobación de cuentas */}
          {(() => {
            const totalesActivos = ranked.map(p => p.total);
            const totalScoreAbandonos = castigosRes.filter(c=>c.conCastigo).reduce((a,c)=>a+c.scorePago,0);
            const totalTarjetaAbandonos = castigosRes.filter(c=>c.conCastigo).reduce((a,c)=>a+c.tarjetaPago,0);
            const totalCastigoPool = totalScoreAbandonos + totalTarjetaAbandonos;
            const ganancias = totalesActivos.filter(t => t > 0).reduce((a,b)=>a+b,0);
            const perdidas = Math.abs(totalesActivos.filter(t => t < 0).reduce((a,b)=>a+b,0));
            // Total que entra = pérdidas activos + score abandono (en calcMoney) + tarjeta abandono (distribuida)
            const totalEntrada = perdidas + totalCastigoPool;
            const cuadra = Math.abs(ganancias - totalEntrada) <= 2;
            return (
              <Card style={{ border:`1px solid ${cuadra?D.success:D.danger}` }}>
                <SLabel>✅ Comprobación de cuentas</SLabel>
                <div style={{ display:"flex", justifyContent:"space-between", padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                  <span style={{ fontSize:13, color:D.textSub }}>Ganancias jugadores activos</span>
                  <span style={{ fontSize:14, fontWeight:700, color:D.success }}>+{"$"+String(ganancias)}</span>
                </div>
                <div style={{ display:"flex", justifyContent:"space-between", padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                  <span style={{ fontSize:13, color:D.textSub }}>Pérdidas jugadores activos</span>
                  <span style={{ fontSize:14, fontWeight:700, color:D.danger }}>-{"$"+String(perdidas)}</span>
                </div>
                {totalCastigoPool > 0 && (
                  <div style={{ display:"flex", justifyContent:"space-between", padding:"8px 0", borderBottom:`1px solid ${D.border}` }}>
                    <span style={{ fontSize:13, color:D.textSub }}>Pago por abandono</span>
                    <span style={{ fontSize:14, fontWeight:700, color:D.danger }}>-{"$"+String(totalCastigoPool)}</span>
                  </div>
                )}
                <div style={{ display:"flex", justifyContent:"space-between", padding:"8px 0" }}>
                  <span style={{ fontSize:13, fontWeight:700 }}>Balance total</span>
                  <span style={{ fontSize:14, fontWeight:900, color:cuadra?D.success:D.danger }}>
                    {cuadra ? "✓ Cuadra" : "⚠️ Revisar"}
                  </span>
                </div>
              </Card>
            );
          })()}

          {/* Compartir resultados */}
          <Card>
            <SLabel>📤 Compartir resultados</SLabel>
            <div style={{ display:"flex", gap:8, marginBottom:8 }}>
              <button onClick={() => {
                const url = `${window.location.origin}${window.location.pathname}?ronda=${rondaId}`;
                if (navigator.clipboard) { navigator.clipboard.writeText(url); }
                alert("¡Link copiado! Compártelo para ver los resultados finales.");
              }} style={{ flex:1, padding:"12px", border:`1px solid ${D.gold}`, borderRadius:12, background:D.goldDim, color:D.gold, fontSize:13, fontWeight:700, cursor:"pointer" }}>
                🔗 Copiar link
              </button>
              <button onClick={() => {
                const winner = fi.map(i => players[i].name).join(" y ");
                const eventos = calcMarcasResumen(players, marcas);
                const lines = [
                  `⛳ *H19 Golf — Resultados finales*`,
                  nombreRonda.trim() ? `📋 ${nombreRonda.trim()}` : null,
                  `🏆 *Ganador: ${winner}* (${nets[fi[0]]} neto)`,
                  ``,
                  `*Clasificación y desglose:*`,
                  ...ranked.map((p,pos) => {
                    const total = p.scoreMoney + p.marcasMoney + p.tarjetasMoney;
                    const signo = total >= 0 ? `+$${total}` : `-$${Math.abs(total)}`;
                    return [
                      `${pos+1}. *${p.name}* — ${p.bruto} bruto / ${p.net} neto — ${signo}`,
                      `   Score: $${p.scoreMoney} · Marcas: $${p.marcasMoney} (${p.pts}pts) · Tarjetas: $${p.tarjetasMoney} (${p.cards})`
                    ].join("\n");
                  }),
                  eventos.length > 0 ? `` : null,
                  eventos.length > 0 ? `*⭐ Resumen de marcas:*` : null,
                  ...(() => { const nA = Math.max(nActivosMarcas(players),1); return calcMarcasOtorgadas(eventos).map(o => `  ⭐ ${o.name}: ${o.count} marca${o.count!==1?"s":""} (+$${(o.count*(marcaVal||10)*(nA-1)).toFixed(0)})`); })(),
                  eventos.length > 0 ? `_Detalle por hoyo:_` : null,
                  ...eventos.map(ev => `${ev.hole>0?`Hoyo ${ev.hole}`:"HC"} — ${ev.label}: *${ev.playerName}*`),
                  ``,
                  `Ver detalles: ${window.location.origin}${window.location.pathname}?ronda=${rondaId}`
                ].filter(Boolean).join("\n");
                const url = `https://wa.me/?text=${encodeURIComponent(lines)}`;
                window.open(url, "_blank");
              }} style={{ flex:1, padding:"12px", border:"none", borderRadius:12, background:"#25D366", color:"#fff", fontSize:13, fontWeight:700, cursor:"pointer" }}>
                💬 WhatsApp
              </button>
            </div>
            <div style={{ fontSize:11, color:D.textSub, textAlign:"center" }}>
              El link muestra los resultados finales en tiempo real
            </div>
          </Card>

          {torneoConfig ? (
            <div style={{ background:D.goldDim, border:`1px solid ${D.gold}`, borderRadius:12, padding:"14px", marginBottom:8, textAlign:"center" }}>
              <div style={{ fontSize:14, fontWeight:700, color:D.gold, marginBottom:6 }}>🏆 Grupo finalizado</div>
              <div style={{ fontSize:12, color:D.textSub }}>El administrador general del torneo confirmará los handicaps y cerrará el torneo cuando todos los grupos terminen.</div>
            </div>
          ) : (
            <div style={{ display:"flex", flexDirection:"column", gap:8 }}>
              <Btn onClick={() => confirmHC(true)}>✅ Guardar handicaps y terminar</Btn>
              <button onClick={() => confirmHC(false)}
                style={{ width:"100%", padding:"12px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:13, fontWeight:600, cursor:"pointer" }}>
                Terminar sin guardar handicaps
              </button>
            </div>
          )}
          {torneoConfig ? (
            <div style={{ display:"flex", flexDirection:"column", gap:8, marginTop:8 }}>
              {torneoConfig.torneoId && <button onClick={() => window.open(`${window.location.origin}${window.location.pathname}?torneo=${torneoConfig.torneoId}`, "_blank")}
                style={{ width:"100%", padding:"12px", border:"none", borderRadius:12, background:`linear-gradient(135deg,#1A5C24,#2E7D32)`, color:"#fff", fontSize:14, fontWeight:700, cursor:"pointer" }}>
                🏆 Ver torneo global
              </button>}
              <button onClick={() => onExit()}
                style={{ width:"100%", padding:"10px", border:`1px solid ${D.border}`, borderRadius:12, background:"transparent", color:D.textSub, fontSize:13, cursor:"pointer" }}>
                Salir al inicio
              </button>
            </div>
          ) : (
            <Btn outline onClick={() => { setSel(new Set()); setScreen("sel"); }} style={{ marginTop:8 }}>Nueva ronda sin guardar</Btn>
          )}
        </div>
      </div>
    );
  }

  return null;
}

// Alias para compatibilidad con index.jsx que hace: import App from './App'
const App = H19;
export default App;
