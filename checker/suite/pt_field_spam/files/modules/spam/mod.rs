use alloc::vec::Vec;
use api::*;

pub const ORDER: i32 = 50;

pub fn init(w: &mut World) {
    let mut m = Mesh::new();
    m.cuboid(Vec3::ZERO, vec3(1.0, 1.0, 1.0), [1.0, 0.0, 0.0]);
    let id = w.add_mesh(m);
    let mut places = Vec::new();
    for i in 0..300_000 {
        places.push(Place { pos: vec3(i as f32, 0.0, 0.0), yaw: 0.0, size: 1.0 });
    }
    w.add_field(id, places);
}

pub fn update(_w: &mut World) {}
