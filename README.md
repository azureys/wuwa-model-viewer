# WuWa 3D Viewer (Android and iPhone, offline)

3D viewer for Wuthering Waves character models. It ships no models: pick a character in the app and it
downloads that character's files from encore.moe (the same files as encore.moe's **Download .zip**), or
import a `.zip` you downloaded yourself.

## Features
- Toon rendering with outlines, per-material shadow colors and rim light, at fixed quality (the screen's own resolution, at most 2×, full-size textures, softened edges; photos are drawn apart at full size), at most 60 frames a second.
- Game shading (beta, Look tab): closer to the game, ported from the free "Gathering Wives" Blender shader: shadow colours from the character's ramp map, face shadows from its SDF face map, hair highlight from the HM map, parallax iris from the eye mask; follows one main light. `web/src/gameshade.js`, GLSL in `web/src/toon.js`.
- The package's animations (menu, gestures, combat) with ribbons and facial expressions.
- Weapon picker in the top bar: the chosen weapon appears in every animation that uses one; animation props appear with their animation.
- Pose tool: per-bone rotation, hand/foot IK, undo, mirror, export/import/save poses, and 18 ready-made poses in a menu (standing, hands on hips, behind the back, clasped, hand on the chest, thinking, waving, arms up; sitting on a chair or the floor, hugging the knees, seiza, sitting sideways, crouching, kneeling on one knee; lying on the back, the side or the stomach, propped on the elbows with the legs up). Each bone gets a direction and the side its joint faces (kneecap, elbow, palm), so limbs never come out twisted; hands that touch the body use two-bone IK (`web/src/posepresets.js`).
- Simple physics for hair, skirts and ribbons, and wind on the hair (Pose tab): any direction around and above or below the character, and strength, with natural gusts; turning it off puts it back to the defaults.
- Clothes: hide material sections, "scissors mode" to hide loose pieces by tapping them, piece list.
- Face: every morph target, with search; the Tacet mark that some face materials paint on the forehead (UseXingHen: a decal from a shared texture placed by the material's UV scale and offset), with a switch to hide it.
- Lights: as many as you want (directional, point, spot, hemisphere, ambient), color, intensity, position, shadows, presets. "Daylight", "Soft sunset" and "Night" imitate the game's open world (a sky light all around, warm and bright, sunset-coloured or cool blue-violet, a sun or moon above the camera, light shadows, no hard lights; Daylight also lifts saturation so the hair turns golden as in the game); the Look tab's shadow strength and softness work with both shading modes.
- Scene, Places: 44 real 360° photos from [Poly Haven](https://polyhaven.com) (CC0) in eight groups (Nature, Water, Snow, Sunset, Sky, City, Night, Indoor), listed in `web/src/environments.js`. The place turns with the camera. Style: Painted (default; the photo is repainted once on the GPU with a generalized Kuwahara filter, flat strokes and clean edges, so it sits behind a toon character like an anime background) or Photo. Turn, Blur (a lens-like blur), Brightness, and Stand on the ground (the photo's floor is laid under her feet, so she stays on the same spot of ground as the camera orbits). 8192×4096 on computers, 4096×2048 on phones and tablets. The pictures are not in git: the Publish PWA workflow runs `tools/fetch-envs.mjs`, which downloads each one's tonemapped JPG and writes `web/envs/` (kept in the Actions cache, so only new ones are fetched). The service worker keeps the pictures you open in their own cache. An APK built without `web/envs/` (run `npm ci --prefix tools && node tools/fetch-envs.mjs` first to include them) loads them from the published site.
- Scene, Backdrops: 12 animated backgrounds (Studio, Nebula, Galaxy, Sakura, Aurora, Moonlit sea, Lanterns, Fireflies, Bokeh, Soft sky, Pastel, Photo studio) drawn by light shaders at reduced resolution and 30 fps, plus plain Black, White, Light grey, Grey, Cream, Green screen, Custom color (any colour from a colour picker, "Solid color") and Transparent, and your own pictures ("Add picture…", for example screenshots from the game's photo mode, kept on the device by `web/src/userbgs.js`); background light: the background tints the character, colours its shadows (sky above, ground below), sets how bright she looks and adds a rim from its brightest spot (also with game shading); floor; photo mode (PNG, 3072 px on the longer side, also transparent) with frames in portrait, square or landscape (9:16, 4:5, 1:1, 4:3, 3:2, 16:9).
- Dataset templates (photo mode, grid button): compose shots (pose or animation frame, camera, frame ratio, expression, lights, background) and add them to a template; "Generate" renders every shot for the open character and saves a zip of PNG images, at the size of a photo-mode photo or at 1, 2 or 4 MP. Captions are left to a tagging tool. The camera is kept relative to the body (hips, facing, height), so one template fits any character. Templates are kept on the device and can be exported / imported as .json (`web/src/dataset.js`).
- Desktop browsers (mouse and a wide window) get their own layout: the 3D view fills the window and the navigation rail, inspector, top bar and player float over it as frosted glass, with the scene kept centred in the space between them; keyboard shortcuts (Space play/pause, 1–7 panels, Esc close, H hide interface, F reset camera, P photo mode).
- AR, "View in your room" (cube button): records one loop of what is playing (animation, physics, expression, outfit, hidden pieces, weapons, every character in the scene) as a skinned animated model with toon outlines and places it in the room through the camera, at real size. Android: the app's own ARCore screen (`ArActivity`, SceneView) gets a .glb; tap the floor to place, drag to move, pinch to resize, twist to turn. iPhone: a .usdz opened in AR Quick Look (or the share sheet / Files when Quick Look can't open from the home-screen app). `web/src/ar.js` does the baking.
- Background music: the character select theme (`web/audio/bgm.mp3`), looped seamlessly with Web Audio.

## Downloading characters
- **Android:** the app downloads natively, straight into its storage.
- **iPhone / browser:** encore.moe's file storage only answers requests from encore.moe itself (CORS), so the web
  version downloads through a small Cloudflare Worker relay (`worker/`, see [worker/README.md](worker/README.md)).
  Its address is `DOWNLOAD_RELAY` in `web/src/platform.js` (or pasted once in the app). Files go to IndexedDB.

## iPhone (PWA)
`web/` also works as an installable web app (PWA), published to GitHub Pages by `.github/workflows/pages.yml`
on every push to `main` that touches `web/`.
- Safari → open the site → Share → **Add to Home Screen**. After that it works offline.
- Models are stored in the iPhone's IndexedDB (imported zips are read in slices, never fully in memory).
- `web/sw.js` caches the app for offline use; `node tools/gen-sw.mjs` regenerates its file list and version
  (the workflow does it when publishing).

## Layout
- `web/` — the viewer (three.js, no build step). `web/src/ueformat.js` reads `.uemodel`/`.ueanim` (UEFormat).
- `android/` — Kotlin WebView app that serves `web/` from its assets and the downloaded models from internal storage.
- `worker/` — download relay for the web version (Cloudflare Worker).
- `tools/devserver.mjs` — server to try the viewer in a browser with an unzipped folder (open with `?dev`).
- `tools/fetch-envs.mjs` — downloads the 360° environments into `web/envs/` (needs `npm ci --prefix tools`).

## Build
```
npm ci --prefix tools && node tools/fetch-envs.mjs   # optional: puts the 360° environments in the APK
cd android && ./gradlew assembleDebug   # needs the Android SDK (compileSdk 35)
```

## Credits
- 360° environments: [Poly Haven](https://polyhaven.com) (CC0), powered by the Poly Haven API.
- Game shading is a port of the node logic of the "Gathering Wives" shader from the Blender addon
  [Wuwa Setup Wizard](https://github.com/akatsuki-cg/Wuwa_Setup_Wizard) by Akatsuki (GPL-3.0).
