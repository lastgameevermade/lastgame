//! Character: walks with W/S, turns with A/D (or arrows), sprints with Shift
//! and jumps with Space. Arms and legs swing with the pace. Hidden while driving.

use api::*;

pub const ORDER: i32 = 20;
pub const SPAWN: Vec3 = vec3(-7.0, 0.0, 10.0);
pub const RADIUS: f32 = 0.4;
const WALK: f32 = 5.0;
const SPRINT: f32 = 8.5;
const BACK: f32 = 2.5;
const TURN: f32 = 2.6;
/// Speed up at take-off and the pull back down: a jump is about 1 m high and 0.7 s long.
const JUMP: f32 = 5.6;
const GRAVITY: f32 = 16.0;

/// Where the legs and the arms hang from, as the character sees it: x to its left, z ahead.
const HIP: Vec3 = vec3(0.095, 0.9, 0.0);
const SHOULDER: Vec3 = vec3(0.35, 1.5, 0.0);
/// How far a limb turns per metre covered.
const STRIDE: f32 = 2.2;

#[derive(Default)]
struct Character {
    body: Option<MeshId>,
    leg: Option<MeshId>,
    arm: Option<MeshId>,
    /// Speed up, while in the air.
    up: f32,
    /// Where in a step the legs are, how wide they swing and how far the body leans ahead.
    step: f32,
    swing: f32,
    lean: f32,
}

pub fn init(w: &mut World) {
    w.avatar = Avatar { pos: SPAWN, yaw: 0.0, driving: false };
    // Every part is built around the joint it turns on.
    let mut body = Mesh::new();
    body.cuboid(vec3(0.0, 0.32, 0.0), vec3(0.28, 0.32, 0.16), [0.85, 0.45, 0.15]); // torso
    body.cuboid(vec3(0.0, 0.83, 0.0), vec3(0.16, 0.18, 0.16), [0.9, 0.75, 0.6]); // head
    body.cuboid(vec3(0.0, 0.86, 0.17), vec3(0.1, 0.035, 0.02), [0.1, 0.1, 0.12]); // eyes, so you see which way is front
    let mut leg = Mesh::new();
    leg.cuboid(vec3(0.0, -0.45, 0.0), vec3(0.085, 0.45, 0.12), [0.2, 0.25, 0.45]);
    let mut arm = Mesh::new();
    arm.cuboid(vec3(0.0, -0.2, 0.0), vec3(0.07, 0.24, 0.09), [0.85, 0.45, 0.15]); // sleeve
    arm.cuboid(vec3(0.0, -0.52, 0.0), vec3(0.06, 0.08, 0.08), [0.9, 0.75, 0.6]); // hand
    let (body, leg, arm) = (w.add_mesh(body), w.add_mesh(leg), w.add_mesh(arm));
    w.with::<Character, _>(|c, _| (c.body, c.leg, c.arm) = (Some(body), Some(leg), Some(arm)));
}

/// A part of the character at `a`: hung at `joint` and tipped by `tip`
/// around the line through both shoulders. A positive tip brings what is above
/// the joint ahead and what is below it back.
fn part(a: Avatar, joint: Vec3, tip: f32) -> Mat4 {
    let (c, n) = (cos(a.yaw), sin(a.yaw));
    let (ct, nt) = (cos(tip), sin(tip));
    Mat4([
        c, 0.0, -n, 0.0, //
        n * nt, ct, c * nt, 0.0, //
        n * ct, -nt, c * ct, 0.0, //
        a.pos.x + c * joint.x + n * joint.z, a.pos.y + joint.y, a.pos.z - n * joint.x + c * joint.z, 1.0,
    ])
}

pub fn update(w: &mut World) {
    if w.avatar.driving {
        w.with::<Character, _>(|c, _| c.up = 0.0);
        return;
    }
    let i = w.input;
    let mut a = w.avatar;
    if i.left {
        a.yaw += TURN * DT;
    }
    if i.right {
        a.yaw -= TURN * DT;
    }
    a.yaw = wrap_angle(a.yaw);
    let speed = if i.forward && i.sprint { SPRINT } else if i.forward { WALK } else if i.back { -BACK } else { 0.0 };
    let y = a.pos.y;
    a.pos = w.collide(a.pos + Vec3::from_yaw(a.yaw) * (speed * DT), RADIUS).0;
    w.with::<Character, _>(|c, w| {
        let on_ground = y <= 0.0;
        if on_ground && i.jump {
            c.up = JUMP;
        }
        a.pos.y = y + c.up * DT;
        c.up -= GRAVITY * DT;
        if a.pos.y <= 0.0 {
            (a.pos.y, c.up) = (0.0, 0.0);
        }
        w.avatar = a;

        // In the air the legs hold a stride and the arms go up.
        let air = a.pos.y > 0.0;
        c.step = wrap_angle(c.step + speed * STRIDE * DT);
        let wide = if air { 0.0 } else if speed > WALK { 0.95 } else if speed != 0.0 { 0.55 } else { 0.0 };
        c.swing = lerp(c.swing, wide, 0.2);
        c.lean = lerp(c.lean, if speed > WALK { 0.3 } else { 0.0 }, 0.15);
        let s = sin(c.step) * c.swing;
        let (legs, arms) = if air { ([-0.7, 0.5], [-2.6, -2.6]) } else { ([s, -s], [-s, s]) };
        let (Some(body), Some(leg), Some(arm)) = (c.body, c.leg, c.arm) else { return };
        w.draw(body, part(a, vec3(0.0, HIP.y, 0.0), c.lean));
        for (side, k) in [(1.0, 0), (-1.0, 1)] {
            w.draw(leg, part(a, vec3(HIP.x * side, HIP.y, 0.0), legs[k]));
            // The shoulders lean with the body.
            let shoulder = vec3(SHOULDER.x * side, HIP.y + (SHOULDER.y - HIP.y) * cos(c.lean), (SHOULDER.y - HIP.y) * sin(c.lean));
            w.draw(arm, part(a, shoulder, arms[k] + c.lean));
        }
    });
}
