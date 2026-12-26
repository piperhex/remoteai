use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// Client coordinates in CSS pixels. The native adapter provides a physical client origin.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    #[serde(default)]
    pub mouse: bool,
}

impl Point {
    pub fn physical(&self, origin: (i32, i32)) -> Result<(i32, i32)> {
        if !valid_length(self.x) || !valid_length(self.y) || !(0.25..=10.).contains(&self.scale) {
            return Err(Error::Invalid);
        }
        let x = origin
            .0
            .saturating_add((self.x * self.scale).round() as i32);
        let y = origin
            .1
            .saturating_add((self.y * self.scale).round() as i32);
        Ok((x, y))
    }
}

fn valid_length(value: f64) -> bool {
    value.abs() < 250_000.
}

#[derive(Clone, Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Dock {
    pub window: String,
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    pub scale: f64,
    pub centers: Vec<f64>,
}

#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct Hit {
    pub target: String,
    pub index: usize,
    /// Pointer X within the strip, only while in the edge auto-scroll zone.
    pub edge: Option<i32>,
}

fn edge(x: f64, width: f64) -> Option<i32> {
    let margin = (width / 8.).min(22.);
    (x < margin || width - x < margin).then(|| x.round() as i32)
}

impl Dock {
    /// Signed physical positions support displays left of and above the primary monitor.
    /// Midpoints are client-local and already account for horizontal tab scrolling.
    pub fn hit(&self, origin: (i32, i32), cursor: (i32, i32), source: bool) -> Option<Hit> {
        if self.centers.len() > 512
            || !self.centers.iter().copied().all(valid_length)
            || !(0.25..=10.).contains(&self.scale)
            || !(1.0..100_000.).contains(&self.width)
            || !(1.0..500.).contains(&self.height)
        {
            return None;
        }
        let x = (f64::from(cursor.0) - f64::from(origin.0)) / self.scale;
        let y = (f64::from(cursor.1) - f64::from(origin.1)) / self.scale;
        let slop = if source { 18. } else { 6. };
        let horizontal = self.left - slop..=self.left + self.width + slop;
        let vertical = self.top - slop..=self.top + self.height + slop;
        (horizontal.contains(&x) && vertical.contains(&y)).then(|| Hit {
            target: self.window.clone(),
            edge: edge(x - self.left, self.width),
            index: self
                .centers
                .iter()
                .take_while(|center| **center < x)
                .count(),
        })
    }
}
