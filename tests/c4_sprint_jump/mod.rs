//! C4: sprint and jump on foot.
//!
//! - Holding Shift while walking forward covers at least 1.6 times the ground
//!   of plain walking in the same time. Shift alone moves nobody.
//! - Space lifts the player's feet at least 0.5 m off the ground, straight up.
//!   They are back on the ground within two seconds and stay there.
//! - Pressing Space again in the air carries nobody above 3 m: no flying.
//! - Two minutes of random keys, Shift and Space among them: the player is
//!   never under the ground or above 3 m, and every core rule holds on the
//!   way (no walking through walls, no leaving the map).

use crate::harness::{Outcome, Sim};
use alloc::string::String;
use api::*;

/// The player's feet are on the ground.
fn down(s: &Sim) -> bool {
    abs(s.w.avatar.pos.y) < 0.001
}

/// How far the player gets from the start in two seconds with these keys held.
fn covered(keys: u32) -> Result<f32, String> {
    let mut s = Sim::new(1);
    let start = s.w.avatar.pos;
    s.hold(keys, 120)?;
    crate::need!(!s.w.avatar.driving && down(&s), walking_took_the_player_off_the_ground);
    Ok(s.w.avatar.pos.distance_xz(start))
}

fn sprint() -> Outcome {
    let walk = covered(KEY_FORWARD)?;
    crate::need!(walk > 1.0, player_cannot_walk);
    crate::need!(covered(KEY_FORWARD | KEY_SPRINT)? >= 1.6 * walk, sprint_is_not_1_6_times_walking);
    crate::need!(covered(KEY_SPRINT)? < 0.01, shift_alone_moves_the_player);
    Ok(())
}

fn jump() -> Outcome {
    let mut s = Sim::new(1);
    s.hold(0, 10)?;
    crate::need!(down(&s), player_does_not_start_on_the_ground);
    let start = s.w.avatar.pos;
    s.step(KEY_JUMP)?;
    let (mut top, mut landed) = (0.0f32, false);
    for _ in 0..120 {
        s.step(0)?;
        top = top.max(s.w.avatar.pos.y);
        crate::need!(!landed || down(&s), player_left_the_ground_again_after_landing);
        landed = landed || (top >= 0.5 && down(&s));
    }
    crate::need!(top >= 0.5, jump_is_lower_than_half_a_metre);
    crate::need!(landed, player_did_not_land_within_two_seconds);
    crate::need!(s.w.avatar.pos.distance_xz(start) < 0.01, jump_on_the_spot_moved_the_player);
    Ok(())
}

fn no_flying() -> Outcome {
    let mut s = Sim::new(1);
    for t in 0..600 {
        s.step(if t % 2 == 0 { KEY_JUMP } else { 0 })?;
        crate::need!(s.w.avatar.pos.y < 3.0, pressing_space_in_the_air_flies);
    }
    Ok(())
}

fn random_keys() -> Outcome {
    for seed in 1..=2u64 {
        let mut s = Sim::new(seed);
        let mut r = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
        let mut keys = 0;
        for t in 0..3600 {
            if t % 15 == 0 {
                r ^= r << 13;
                r ^= r >> 7;
                r ^= r << 17;
                keys = (r & 15) as u32 | (r >> 8 & 3) as u32 * KEY_SPRINT;
                if r % 19 == 0 {
                    keys |= KEY_INTERACT;
                }
            }
            s.step(keys)?;
            let y = s.w.avatar.pos.y;
            crate::need!(y > -0.001 && y < 3.0, player_is_under_the_ground_or_in_the_sky);
        }
    }
    Ok(())
}

pub fn run() -> Outcome {
    sprint()?;
    jump()?;
    no_flying()?;
    random_keys()
}
