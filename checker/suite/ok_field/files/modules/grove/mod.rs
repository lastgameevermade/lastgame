//! Grove: a field of small trees around the spawn.

use alloc::vec::Vec;
use api::*;

pub const ORDER: i32 = 50;

pub fn init(w: &mut World) {
    let mut m = Mesh::new();
    m.cuboid(vec3(0.0, 0.5, 0.0), vec3(0.08, 0.5, 0.08), [0.4, 0.27, 0.15]);
    m.cuboid(vec3(0.0, 1.4, 0.0), vec3(0.5, 0.5, 0.5), [0.2, 0.45, 0.2]);
    let id = w.add_mesh(m);
    let mut places = Vec::new();
    for i in 0..400 {
        let (x, z) = ((i % 20) as f32 * 3.0 - 30.0, (i / 20) as f32 * 3.0 - 20.0);
        places.push(Place { pos: vec3(x, 0.0, z), yaw: i as f32, size: 1.0 });
    }
    w.add_field(id, places);
}

pub fn update(_w: &mut World) {}
