// Preset facial expressions for the Face tab, built from the morph targets every Wuthering Waves
// character face shares (E_ eyes, M_ mouth, B_ brows, Pupil_ pupils, A/E/I/O/U visemes).
// The active preset eases in, scales with an intensity slider and gets an automatic blink.

export const PRESETS = [
  { id: 'neutral', label: 'Neutral', icon: '😐', w: {} },
  { id: 'smile', label: 'Smile', icon: '🙂', w: { M_Smile_L: 0.75, M_Smile_R: 0.75, E_Smile_L: 0.18, E_Smile_R: 0.18, B_Happy: 0.4 } },
  { id: 'happy', label: 'Happy', icon: '😊', w: { E_Smile_L: 0.9, E_Smile_R: 0.9, M_Smile_L: 0.7, M_Smile_R: 0.7, S_01: 0.6, B_Happy: 0.8 } },
  { id: 'laugh', label: 'Laugh', icon: '😆', w: { E_Smile_L: 1, E_Smile_R: 1, Aa: 0.85, M_Smile_L: 0.5, M_Smile_R: 0.5, B_Happy: 1 } },
  { id: 'grin', label: 'Grin', icon: '😁', w: { M_Laugh: 0.9, M_Smile_L: 0.4, M_Smile_R: 0.4, E_Smile_L: 0.3, E_Smile_R: 0.3, B_Cheerful: 0.6 } },
  { id: 'excited', label: 'Excited', icon: '🤩', w: { E_Stare: 0.45, Aa: 0.7, M_Smile_L: 0.6, M_Smile_R: 0.6, B_Up_Add: 0.5, B_Happy: 0.6 } },
  { id: 'winkL', label: 'Wink', icon: '😉', w: { E_Smile_L: 1, M_Smile_L: 0.7, M_Smile_R: 0.7, B_Cheerful: 0.5, B_AH_L: 0.3 } },
  { id: 'winkR', label: 'Wink (other eye)', icon: '😉', w: { E_Smile_R: 1, M_Smile_L: 0.7, M_Smile_R: 0.7, B_Cheerful: 0.5, B_AH_R: 0.3 } },
  { id: 'cheeky', label: 'Cheeky', icon: '😜', w: { E_Smile_R: 1, M_Laugh: 0.75, M_Smile_R: 0.5, B_Cheerful: 0.6, B_AH_R: 0.4 } },
  { id: 'smug', label: 'Smug', icon: '😏', w: { M_Smile_L: 1, M_Ennui_R: 0.3, E_Insipid: 0.65, B_AH_L: 0.8, B_Flat: 0.4, Pupil_L: 0.15 } },
  { id: 'shy', label: 'Shy', icon: '☺️', w: { M_Smile_L: 0.45, M_Smile_R: 0.45, E_Smile_L: 0.35, E_Smile_R: 0.35, B_Sad: 0.55, Pupil_Down: 0.3 } },
  { id: 'calm', label: 'Eyes closed', icon: '😌', blink: false, w: { E_Close: 1, M_Smile_L: 0.35, M_Smile_R: 0.35, B_Happy: 0.3 } },
  { id: 'sleepy', label: 'Sleepy', icon: '😪', w: { E_Close: 0.6, E_Insipid: 0.35, B_Sad: 0.35, M_OpenSmall: 0.15, M_Ennui_L: 0.2, M_Ennui_R: 0.2 } },
  { id: 'bored', label: 'Bored', icon: '😑', w: { E_Insipid: 0.75, B_Flat: 0.6, M_Ennui_L: 0.5, M_Ennui_R: 0.5 } },
  { id: 'thinking', label: 'Thinking', icon: '🤔', w: { Pupil_Up: 0.25, Pupil_L: 0.3, B_AH_L: 0.7, E_Focus: 0.3, M_Ennui_L: 0.5, M_Nutcracker: 0.2 } },
  { id: 'serious', label: 'Serious', icon: '😠', w: { E_Focus: 0.6, B_Anger: 0.45, B_Inside_Add: 0.4, M_Nutcracker: 0.45 } },
  { id: 'angry', label: 'Angry', icon: '😡', w: { B_Anger: 1, E_Anger: 0.8, M_Anger: 0.8 } },
  { id: 'furious', label: 'Furious', icon: '🤬', w: { B_Anger: 1, E_Anger: 1, E_Stare: 0.3, M_ScaredTooth: 0.9, Pupil_Scale: 0.25 } },
  { id: 'pout', label: 'Pout', icon: '😤', w: { B_Anger: 0.55, E_Insipid: 0.35, M_Ennui_L: 0.55, M_Ennui_R: 0.55, M_Anger: 0.35, U: 0.3 } },
  { id: 'sad', label: 'Sad', icon: '😢', w: { B_Sad: 1, E_Sad: 0.75, M_Ennui_L: 0.45, M_Ennui_R: 0.45, Pupil_Down: 0.15 } },
  { id: 'upset', label: 'Upset', icon: '😣', blink: false, w: { B_Sad: 1, E_Close: 0.85, E_Anger: 0.3, M_Scared: 0.7 } },
  { id: 'surprised', label: 'Surprised', icon: '😮', w: { E_Stare: 0.85, B_Up_Add: 0.9, M_O: 0.6, Pupil_Scale: 0.2 } },
  { id: 'shocked', label: 'Shocked', icon: '😱', w: { E_Stare: 1, B_Up_Add: 1, B_Sad: 0.3, M_ScaredTooth: 0.5, Aa: 0.5, Pupil_Scale: 0.5 } },
  { id: 'scared', label: 'Scared', icon: '😨', w: { B_Sad: 0.9, E_Stare: 0.6, M_Scared: 0.8, Pupil_Scale: 0.35 } },
  { id: 'disgust', label: 'Disgusted', icon: '😒', w: { E_Insipid: 0.6, E_Anger: 0.35, B_Anger: 0.5, M_Ennui_L: 0.7, M_Trapezoid: 0.2, Pupil_R: 0.3 } },
];
export const PRESET_BY_ID = Object.fromEntries(PRESETS.map((p) => [p.id, p]));

// Morphs that close the eyes; a preset that already closes them gets no blink on top.
const EYE_CLOSERS = ['E_Close', 'E_Smile_L', 'E_Smile_R'];

const damp = (cur, target, rate, dt) => cur + (target - cur) * (1 - Math.exp(-rate * dt));

export class FaceExpression {
  constructor() {
    this.id = null;          // null = the animation drives the face
    this.intensity = 1;
    this.autoBlink = true;
    this.cur = new Map();    // morph → eased weight
    this.blinkT = -1; this.nextBlink = 2;
  }
  get active() { return this.id != null; }
  set(id) {
    if (this.id == null && id != null) this.cur.clear();
    this.id = id && PRESET_BY_ID[id] ? id : null;
  }
  // Returns morph → weight for every morph the preset controls (all face morphs while a preset is on),
  // or null when the animation should drive the face.
  update(dt, faceMorphs) {
    if (this.id == null) return null;
    const p = PRESET_BY_ID[this.id];
    const k = this.intensity;
    for (const m of faceMorphs) {
      const target = Math.min(1, (p.w[m] ?? 0) * k);
      const v = damp(this.cur.get(m) ?? 0, target, 14, dt);
      this.cur.set(m, Math.abs(v - target) < 1e-4 ? target : v);
    }
    // blink: quick close/open every 2–6 s, faded out when the eyes are already mostly shut
    let blink = 0;
    const shut = Math.max(...EYE_CLOSERS.map((m) => this.cur.get(m) ?? 0));
    if (this.autoBlink && p.blink !== false && shut < 0.7) {
      if (this.blinkT < 0) {
        this.nextBlink -= dt;
        if (this.nextBlink <= 0) { this.blinkT = 0; this.nextBlink = 2 + Math.random() * 4; if (Math.random() < 0.15) this.nextBlink = 0.25; }
      } else {
        this.blinkT += Math.min(dt, 0.05); // slow frames still show the closed lid
        const D = 0.16;
        blink = this.blinkT < D ? Math.sin((this.blinkT / D) * Math.PI) : 0;
        if (this.blinkT >= D) this.blinkT = -1;
      }
    } else this.blinkT = -1;
    const out = new Map(this.cur);
    if (blink > 0) {
      out.set('E_Close', Math.max(out.get('E_Close') ?? 0, blink * (1 - shut)));
      // wide eyes would fight the lid closing
      if (out.has('E_Stare')) out.set('E_Stare', out.get('E_Stare') * (1 - blink));
    }
    return out;
  }
}
