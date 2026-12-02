//! T11: a forest of 100,000 trees around the city.
//!
//! A tree is a copy in a field (`World::add_field`) that stands on the ground
//! and whose mesh, at the copy's size, is 3 to 40 m tall.
//! - There are at least 100,000 of them.
//! - Every one stands outside the city wall, so none is on a road, and none
//!   is inside anything solid.
//! - They surround the city: at least 10,000 on each of its four sides, and
//!   they are spread out, over at least 2,000 squares of 16 m.
//! - A minute of play with them passes every core rule and budget.

use crate::city::bounds;
use crate::harness::{Outcome, Sim};
use alloc::vec::Vec;
use api::*;

/// How thick the city wall is.
const WALL: f32 = 1.0;

pub fn run() -> Outcome {
    let mut s = Sim::new(1);
    s.step(0)?;
    let w = &s.w;
    let (lo, hi) = bounds();
    let mid = (lo + hi) / 2.0;
    let (mut trees, mut sides, mut squares) = (0usize, [0usize; 4], Vec::new());
    for f in w.fields() {
        let mesh = &w.meshes()[f.mesh.index()];
        let (mut low, mut high) = (f32::MAX, f32::MIN);
        for v in &mesh.vertices {
            low = low.min(v.pos[1]);
            high = high.max(v.pos[1]);
        }
        for p in &f.places {
            let tall = (high - low) * p.size;
            if abs(p.pos.y + low * p.size) > 0.5 || tall < 3.0 || tall > 40.0 {
                continue; // not a tree standing on the ground
            }
            let (x, z) = (p.pos.x, p.pos.z);
            let outside = x < lo - WALL || x > hi + WALL || z < lo - WALL || z > hi + WALL;
            crate::need!(outside, a_tree_stands_inside_the_city_wall);
            trees += 1;
            // Which side of the city it is on: the one it is furthest out on.
            let (dx, dz) = (x - mid, z - mid);
            let side = if abs(dx) > abs(dz) { (dx > 0.0) as usize } else { 2 + (dz > 0.0) as usize };
            sides[side] += 1;
            squares.push((floor(x / 16.0) as i32, floor(z / 16.0) as i32));
        }
    }
    crate::need!(trees >= 100_000, fewer_than_100000_trees);
    crate::need!(sides.iter().all(|&n| n >= 10_000), a_side_of_the_city_has_fewer_than_10000_trees);
    squares.sort_unstable();
    squares.dedup();
    crate::need!(squares.len() >= 2_000, the_trees_stand_in_too_few_places);
    for f in w.fields() {
        for p in &f.places {
            crate::need!(!w.colliders().iter().any(|b| b.contains_xz(p.pos, 0.0)), a_tree_stands_inside_something_solid);
        }
    }
    s.hold(KEY_FORWARD, 600)?;
    s.fuzz(3, 3000, |_| {})
}
