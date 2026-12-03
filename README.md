# Acoustic Projectile Localization: Showcase Version

This is the booth version of the [projectile TDOA simulator](https://github.com/willramsey12/projectile-tdoa-simulator). It's been reworked for a 24" monitor (1920×1080) and an Xbox controller you aim and fire with.

What changed from the original:
- **Mic layout:** 4 microphones on a 2 m × 2 m frame. M1 (0, 0) and M2 (0, 1.5) sit on the left edge; M3 (2, 2) and M4 (2, 0.5) sit on the right edge.
- **Solver:** a new 4-mic TDOA solver that uses only the time differences relative to M1.
- **Controls:** aim and fire with the Xbox controller. Mouse and keyboard still work as a backup.
- **Visuals:** a full-screen light theme, plus the TDOA curves drawn after each shot. The estimate is where the curves cross.

## Files

| File | What's in it |
|---|---|
| `tdoa.js` | Physics and math only: mic positions, arrival times, and the localization solver |
| `sim.js` | Drawing, animation, and input (controller, mouse, keyboard). The settings are at the top. |
| `index.html` / `style.css` | Page layout and styling |

## Running it at the booth

1. **Pair the controller.** On the Mac, open System Settings → Bluetooth. Hold the small pair button on top of the controller until the Xbox logo flashes fast, then click Connect.
2. Open `index.html` in **Google Chrome**. Rumble only works in Chrome or Edge.
3. Press **A** once so the browser picks up the controller. The badge in the top right turns green.
4. Press **F** to go full screen.

No internet connection is needed. Everything runs from the local files.

| Input | Action |
|---|---|
| Left stick | Aim (push farther to move faster) |
| D-pad | Fine aim |
| A or right trigger | Fire |
| B | Clear |
| Mouse | Click on the grid to fire |
| Keyboard | Arrows aim (hold Shift for fine aim), Space fires, Esc clears, F toggles full screen |

## Settings (top of `sim.js`)

- `TIME_SCALE`: how slow the slow-motion wave is. Smaller values are slower.
- `AIM_SPEED`, `FINE_SPEED`, `DEADZONE`: how the controller feels.
- `SHOW_HYPERBOLAS`, `RUMBLE`: turn those features on or off.

The frame size and mic positions are at the top of `tdoa.js`. That list is the only place to change them: the drawing and the side panel both read from it.

## How the solver works

The bullet crosses the frame at an unknown point (x, y). The sound spreads out from that point as a circle, and each mic records when it arrives. The real hardware never knows the moment the bullet passed, so the solver only uses the **time differences** Δtᵢ = tᵢ − t₁.

1. **Direct linear solve.** Each mic's distance can be written as rᵢ = r₁ + c·Δtᵢ. Square both sides and subtract r₁². The x² + y² terms cancel, which leaves three linear equations in x, y and r₁. Those are solved directly with Cramer's rule.
2. **Refinement.** For some bullet positions those three equations stop being independent, and step 1 becomes unreliable. To cover that, the solver also takes the best point from a coarse 40 × 40 grid as a second starting point. From each start, it uses Levenberg–Marquardt to adjust (x, y) until (rᵢ − r₁) matches c·Δtᵢ for all three mics, then keeps whichever result matches best.

Tested on 160,000 bullet positions across the frame, the largest error was about 4 × 10⁻¹⁵ m, which is floating-point round-off. The simulated timing data is perfect, so the displayed error is 0.000 mm.
