# Electronic Downrange Target System: Acoustic Bullet Localization Simulation

**Team S26-585 · Colorado School of Mines Capstone Design**

This is the booth version of the [projectile TDOA simulator](https://github.com/willramsey12/projectile-tdoa-simulator). Aim with an Xbox controller and fire. The simulation follows the Mach-cone shock wave as it crosses the target frame, records when it reaches each of the four microphones, and solves for the impact point from the time differences alone.

## Model

- **Frame:** 1.6 m × 1.6 m. A 23″ × 35″ silhouette target hangs in the center.
- **Microphones:** Mic 1 (0, 0) and Mic 2 (0, 1.2) are on the left post. Mic 3 (1.6, 1.6) and Mic 4 (1.6, 0.4) are on the right post.
- **Bullet:** 900 m/s, about Mach 2.6. The Mach angle is α = asin(343 / 900) ≈ 22.4°.
- **Shock wave speed across the frame:** c / cos α ≈ 371 m/s. Here is why. A time t after the bullet passes through the frame, it is v·t past it. The cone's radius at the frame is v·t·tan α, so the circle grows at v·tan α = c / cos α.

## Files

| File | What's in it |
|---|---|
| `tdoa.js` | Physics and math only: frame and target size, mic positions, shock-wave speed, and the TDoA solver |
| `sim.js` | Drawing (including the target), animation, and controller/mouse/keyboard input. The settings are at the top. |
| `index.html` / `style.css` | Page layout and the poster color theme |
| `assets/mines-capstone-logo.png` | The header logo |

## Running it at the booth

1. **Pair the controller.** On the Mac, open System Settings → Bluetooth. Hold the pair button on top of the controller until the Xbox logo flashes fast, then click Connect.
2. Open `index.html` in Chrome.
3. Press any button on the controller once. The badge in the top right turns navy and says "Controller connected".
4. Press **F** for full screen.

No internet connection is needed.

| Input | Action |
|---|---|
| Left stick | Aim (push farther to move faster) |
| D-pad | Fine aim |
| Right trigger (RT) | Fire (the controller rumbles) |
| A | Show/hide the timing graph |
| B | Clear |
| X | Hardware timing on/off (0.5 µs timer + jitter) |
| LB | Cycle jitter: 0 → 0.5 → 1 → 2 → 5 → 10 µs (turns hardware timing on) |
| Y | Sensitivity heatmap on/off |
| Mouse | Click on the grid to fire |
| Keyboard | Arrows aim (hold Shift for fine aim), Space fires, Esc clears, **H** hardware timing, **J** jitter, **M** heatmap, **T** timing graph, **F** full screen, **D** diagnostics, **R** test rumble |

### If the controller doesn't rumble
Press **D** to open the diagnostics panel, then press **R** on the keyboard and read the **last rumble** line.

- **`... : complete` but you felt nothing.** The browser sent the rumble command, but it didn't reach the controller. This is usually Bluetooth interference from a USB-C hub or HDMI adapter near the Mac. Move the adapter or hub away from the Mac, try a different port, use a direct USB-C-to-HDMI cable instead of a hub, and keep the controller close.
- **`failed`, `threw` or `NOT available`.** The browser itself can't rumble this controller. Try the other browser (Chrome or Safari).

## Booth features

**Hardware timing (X).** Real captures are rounded down to the STM32 timer's 0.5 µs tick (2 MHz TIM2). The timer's starting point is randomized each shot. Each mic also gets Gaussian timing jitter (σ set with LB), like a comparator triggering on a noisy edge. The solver only sees these "measured" times, so the error becomes realistic and is checked against the ±3 mm design goal. With the timer alone, the error on the target is about 0.05 mm. It reaches roughly 0.7 mm at σ = 2 µs, and starts exceeding 3 mm around σ = 5–10 µs.

**Sensitivity heatmap (Y).** For every point in the frame, the heatmap shows how much timing error each mic can have (worst case over every ± combination) before the solution can miss by more than 3 mm. It uses a linearized TDoA Jacobian. The colors match the poster's MATLAB plots: dark blue means a small margin (sensitive), and yellow means a large margin. For this layout the margin ranges from about 1 µs at the far corners to about 6 µs.

**Timing graph (below the map, A toggles it).** Each mic's row records like an oscilloscope as the shot plays. The N-wave shape (in red) is traced from a real 5.56 mm recording: sharp rise, linear fall through zero, trough, then recompression. A navy line marks the comparator's rising edge, which is the time the timer captures. In hardware timing mode, the edges are the measured times. The Δt values are listed in the side panel.

## How the solver works

The real hardware never knows the moment the bullet passed, so the solver only uses the **time differences** Δtᵢ = tᵢ − t₁.

1. **Direct linear solve.** Each mic's distance can be written as rᵢ = r₁ + c·Δtᵢ, where c is the shock-wave speed. Square both sides and subtract r₁². The x² + y² terms cancel, which leaves three linear equations in x, y and r₁. Those are solved with Cramer's rule.
2. **Refinement.** For some impact points those three equations stop being independent, and step 1 becomes unreliable. To cover that, the solver also takes the best point from a coarse 40 × 40 grid as a second starting point. From each start, it uses Levenberg–Marquardt to adjust (x, y) until (rᵢ − r₁) matches c·Δtᵢ for all three mics, then keeps whichever result matches best.

Tested on 160,000 impact points across the frame, the largest error was about 2 × 10⁻¹⁵ m, which is floating-point round-off. The simulated timing data is perfect, so the displayed error is 0.000 mm.
