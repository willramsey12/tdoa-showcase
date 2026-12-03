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
3. Press **A** once. The badge in the top right turns navy and says "Controller connected".
4. Press **F** for full screen.

No internet connection is needed.

| Input | Action |
|---|---|
| Left stick | Aim (push farther to move faster) |
| D-pad | Fine aim |
| A or right trigger | Fire (the controller rumbles) |
| B | Clear |
| Y | Test rumble |
| Mouse | Click on the grid to fire |
| Keyboard | Arrows aim (hold Shift for fine aim), Space fires, Esc clears, **F** toggles full screen, **D** toggles diagnostics |

### If the controller doesn't rumble
Press **D** to open the diagnostics panel, then press **Y** on the controller and read the **last rumble** line.

- **`... : complete` but you felt nothing.** The browser sent the rumble command, but it didn't reach the controller. This is usually Bluetooth interference from a USB-C hub or HDMI adapter near the Mac. Move the adapter or hub away from the Mac, try a different port, use a direct USB-C-to-HDMI cable instead of a hub, and keep the controller close.
- **`failed`, `threw` or `NOT available`.** The browser itself can't rumble this controller. Try the other browser (Chrome or Safari).

## How the solver works

The real hardware never knows the moment the bullet passed, so the solver only uses the **time differences** Δtᵢ = tᵢ − t₁.

1. **Direct linear solve.** Each mic's distance can be written as rᵢ = r₁ + c·Δtᵢ, where c is the shock-wave speed. Square both sides and subtract r₁². The x² + y² terms cancel, which leaves three linear equations in x, y and r₁. Those are solved with Cramer's rule.
2. **Refinement.** For some impact points those three equations stop being independent, and step 1 becomes unreliable. To cover that, the solver also takes the best point from a coarse 40 × 40 grid as a second starting point. From each start, it uses Levenberg–Marquardt to adjust (x, y) until (rᵢ − r₁) matches c·Δtᵢ for all three mics, then keeps whichever result matches best.

Tested on 160,000 impact points across the frame, the largest error was about 2 × 10⁻¹⁵ m, which is floating-point round-off. The simulated timing data is perfect, so the displayed error is 0.000 mm.
