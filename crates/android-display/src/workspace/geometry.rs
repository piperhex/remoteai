use crate::{Error, Result};
use serde::{Deserialize, Serialize};

/// Offset of the captured pointer within the tab and its strip in CSS pixels.
#[derive(Debug, Default, Clone, Copy, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Grab {
    pub x: f64,
    pub y: f64,
}

/// Client coordinates in CSS pixels. The native adapter provides a physical client origin.
#[derive(Debug, Clone, Copy, Deserialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Point {
    pub x: f64,
    pub y: f64,
    pub scale: f64,
    #[serde(default)]
    pub mouse: bool,
    #[serde(default)]
    pub grab: Grab,
    /// Insertion slot measured by the source renderer. Never used for another window.
    pub slot: Option<usize>,
}

impl Point {
    pub fn physical(&self, origin: (i32, i32)) -> Result<(i32, i32)> {
        if !valid_length(self.x)
            || !valid_length(self.y)
            || !(0.25..=10.).contains(&self.scale)
            || !(0.0..=4096.).contains(&self.grab.x)
            || !(0.0..=500.).contains(&self.grab.y)
            || self.slot.is_some_and(|slot| slot > 512)
        {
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
    /// Pointer X within the destination strip and its offset within the tab.
    pub x: i32,
    pub grab: i32,
}

impl Dock {
    /// Signed physical positions support displays left of and above the primary monitor.
    /// Midpoints are client-local and already account for horizontal tab scrolling.
    pub fn hit(
        &self,
        origin: (i32, i32),
        cursor: (i32, i32),
        source: bool,
        point: &Point,
    ) -> Option<Hit> {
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
        let slop = if source { 8. } else { 6. };
        let horizontal = self.left - slop..=self.left + self.width + slop;
        let vertical = self.top - slop..=self.top + self.height + slop;
        if !horizontal.contains(&x) || !vertical.contains(&y) {
            return None;
        }
        // Incoming tabs are appended for preview and slide left across the existing centers.
        let grab = point.grab.x.round() as i32;
        let within = (x - self.left).round() as i32;
        let slot = point.slot.filter(|_| source);
        let index = slot.unwrap_or_else(|| {
            let edge = self.left + f64::from(within - grab);
            self.centers
                .iter()
                .take_while(|center| **center <= edge)
                .count()
        });
        Some(Hit {
            target: self.window.clone(),
            x: within,
            grab,
            index,
        })
    }
}
