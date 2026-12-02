//! Forest: trees all around the city, outside its wall, as far as the fog
//! lets anyone see. Two kinds, spruce and broadleaf, in patches with
//! clearings between them. They are fields, so the far ones are impostors.

use alloc::vec::Vec;
use api::*;

pub const ORDER: i32 = 7;
/// The forest reaches this far from the middle of the city.
const REACH: f32 = 590.0;
/// The city's own grass ends here, the forest floor goes on from it.
const LAWN: f32 = 400.0;
/// One tree may stand in every square of this size.
const STEP: f32 = 3.2;
/// Trees keep this far from the wall.
const CLEAR: f32 = 5.0;
const FLOOR: [f32; 3] = [0.27, 0.42, 0.22];
/// How far one sees: the fog distance of the whole world.
const FOG: f32 = 420.0;

fn tri(m: &mut Mesh, a: Vec3, b: Vec3, c: Vec3, color: [f32; 3]) {
    let n = (b - a).cross(c - a).normalize();
    let base = m.vertices.len() as u32;
    for p in [a, b, c] {
        m.vertices.push(Vertex { pos: [p.x, p.y, p.z], normal: [n.x, n.y, n.z], color });
    }
    m.indices.extend_from_slice(&[base, base + 1, base + 2]);
}

/// Corner `k` of `n` on a circle of radius `r` around `c`, lying flat.
fn ring(c: Vec3, r: f32, k: f32, n: usize) -> Vec3 {
    let a = 2.0 * PI * k / n as f32;
    c + vec3(sin(a) * r, 0.0, cos(a) * r)
}

/// A tube from a circle around `a` to one around `b`: a trunk.
fn tube(m: &mut Mesh, a: Vec3, ra: f32, b: Vec3, rb: f32, n: usize, color: [f32; 3]) {
    for k in 0..n {
        let (k0, k1) = (k as f32, k as f32 + 1.0);
        tri(m, ring(a, ra, k0, n), ring(a, ra, k1, n), ring(b, rb, k1, n), color);
        tri(m, ring(a, ra, k0, n), ring(b, rb, k1, n), ring(b, rb, k0, n), color);
    }
}

/// A cone standing on `base`, closed underneath.
fn cone(m: &mut Mesh, base: Vec3, r: f32, h: f32, n: usize, color: [f32; 3]) {
    let top = base + vec3(0.0, h, 0.0);
    for k in 0..n {
        let (p0, p1) = (ring(base, r, k as f32, n), ring(base, r, k as f32 + 1.0, n));
        tri(m, p0, p1, top, color);
        tri(m, base, p1, p0, [color[0] * 0.6, color[1] * 0.6, color[2] * 0.6]);
    }
}

/// A rough ball of leaves: two rings of corners between a top and a bottom point.
fn crown(m: &mut Mesh, c: Vec3, r: f32, h: f32, n: usize, color: [f32; 3]) {
    let (low, high) = (c - vec3(0.0, h * 0.35, 0.0), c + vec3(0.0, h * 0.35, 0.0));
    let (bottom, top) = (c - vec3(0.0, h, 0.0), c + vec3(0.0, h, 0.0));
    let dark = [color[0] * 0.8, color[1] * 0.8, color[2] * 0.8];
    for k in 0..n {
        let (k0, k1) = (k as f32, k as f32 + 1.0);
        let (a0, a1) = (ring(low, r, k0, n), ring(low, r, k1, n));
        let (b0, b1) = (ring(high, r * 0.9, k0 + 0.5, n), ring(high, r * 0.9, k1 + 0.5, n));
        tri(m, bottom, a1, a0, dark);
        tri(m, a0, a1, b0, color);
        tri(m, a1, b1, b0, color);
        tri(m, b0, b1, top, color);
    }
}

fn spruce() -> Mesh {
    let mut m = Mesh::new();
    tube(&mut m, Vec3::ZERO, 0.22, vec3(0.0, 1.8, 0.0), 0.16, 5, [0.33, 0.23, 0.15]);
    cone(&mut m, vec3(0.0, 1.3, 0.0), 2.1, 3.0, 7, [0.13, 0.33, 0.2]);
    cone(&mut m, vec3(0.0, 3.1, 0.0), 1.6, 2.7, 7, [0.15, 0.37, 0.22]);
    cone(&mut m, vec3(0.0, 4.8, 0.0), 1.05, 2.5, 7, [0.18, 0.41, 0.25]);
    m
}

fn broadleaf() -> Mesh {
    let mut m = Mesh::new();
    tube(&mut m, Vec3::ZERO, 0.28, vec3(0.0, 3.4, 0.0), 0.18, 5, [0.38, 0.27, 0.17]);
    crown(&mut m, vec3(0.0, 5.0, 0.0), 2.3, 1.9, 6, [0.24, 0.47, 0.2]);
    crown(&mut m, vec3(1.3, 4.1, 0.7), 1.5, 1.2, 6, [0.2, 0.43, 0.19]);
    crown(&mut m, vec3(-1.2, 4.4, -0.8), 1.6, 1.3, 6, [0.27, 0.5, 0.22]);
    crown(&mut m, vec3(0.2, 6.5, -0.2), 1.4, 1.1, 6, [0.3, 0.54, 0.24]);
    m
}

/// A number from 0 to 1 for a square of a grid, the same every time.
fn dice(x: i32, z: i32) -> f32 {
    let mut h = (x as u32).wrapping_mul(0x9e37_79b1) ^ (z as u32).wrapping_mul(0x85eb_ca6b);
    h ^= h >> 15;
    h = h.wrapping_mul(0x2c1b_3c6d);
    h ^= h >> 12;
    (h & 0xffff) as f32 / 65535.0
}

/// A number from 0 to 1 that changes slowly over the ground: hills of `scale` metres.
fn roll(x: f32, z: f32, scale: f32, salt: i32) -> f32 {
    let (fx, fz) = (x / scale, z / scale);
    let (ix, iz) = (floor(fx), floor(fz));
    let (tx, tz) = (fx - ix, fz - iz);
    let (ix, iz) = (ix as i32, iz as i32 + salt * 7919);
    let (sx, sz) = (tx * tx * (3.0 - 2.0 * tx), tz * tz * (3.0 - 2.0 * tz));
    lerp(lerp(dice(ix, iz), dice(ix + 1, iz), sx), lerp(dice(ix, iz + 1), dice(ix + 1, iz + 1), sx), sz)
}

pub fn init(w: &mut World) {
    let (lo, hi) = crate::city::bounds();
    let mid = (lo + hi) / 2.0;

    // The forest floor, around the city's own grass.
    let mut floor_mesh = Mesh::new();
    let (inner, outer, y) = (LAWN, REACH + 60.0, -0.05);
    for (cx, cz, hx, hz) in [
        (0.0, (inner + outer) / 2.0, outer, (outer - inner) / 2.0),
        (0.0, -(inner + outer) / 2.0, outer, (outer - inner) / 2.0),
        ((inner + outer) / 2.0, 0.0, (outer - inner) / 2.0, inner),
        (-(inner + outer) / 2.0, 0.0, (outer - inner) / 2.0, inner),
    ] {
        let c = vec3(mid + cx, y, mid + cz);
        floor_mesh.quad([c + vec3(-hx, 0.0, hz), c + vec3(hx, 0.0, hz), c + vec3(hx, 0.0, -hz), c + vec3(-hx, 0.0, -hz)], FLOOR);
    }
    let floor_id = w.add_mesh(floor_mesh);

    let (mut spruces, mut leaves) = (Vec::new(), Vec::new());
    let n = (2.0 * REACH / STEP) as i32;
    for i in 0..n {
        for j in 0..n {
            let x = mid - REACH + (i as f32 + 0.15 + 0.7 * w.random_f32()) * STEP;
            let z = mid - REACH + (j as f32 + 0.15 + 0.7 * w.random_f32()) * STEP;
            let (yaw, size, pick) = (w.random_f32() * 2.0 * PI, 0.75 + 0.6 * w.random_f32(), w.random_f32());
            if x > lo - CLEAR && x < hi + CLEAR && z > lo - CLEAR && z < hi + CLEAR {
                continue; // the city
            }
            if roll(x, z, 55.0, 4) < 0.24 {
                continue; // a clearing
            }
            let place = Place { pos: vec3(x, 0.0, z), yaw, size };
            // Spruce on one kind of ground, broadleaf on the other, mixed where they meet.
            if roll(x, z, 140.0, 2) + (pick - 0.5) * 0.25 > 0.5 { spruces.push(place) } else { leaves.push(place) }
        }
    }
    let (spruce_id, leaf_id) = (w.add_mesh(spruce()), w.add_mesh(broadleaf()));
    w.add_field(spruce_id, spruces);
    w.add_field(leaf_id, leaves);
    // Clear air, so the forest shows from the city and from above.
    w.light.fog = FOG;
    w.with::<Forest, _>(|f, _| f.floor = Some(floor_id));
}

#[derive(Default)]
struct Forest {
    floor: Option<MeshId>,
}

pub fn update(w: &mut World) {
    if let Some(id) = w.with::<Forest, _>(|f, _| f.floor) {
        w.draw(id, Mat4::IDENTITY);
    }
}
