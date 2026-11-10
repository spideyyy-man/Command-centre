//! ACPI thermal zones. These are firmware values, never per-core sensors.

use crate::metric::Metric;
use serde::Serialize;

const KELVIN_OFFSET: f64 = 273.15;
// Observed here: unused zones report exactly 273 K (about 0 °C) on a running laptop.
const MIN_PLAUSIBLE_C: f64 = 5.0;
const MAX_PLAUSIBLE_C: f64 = 115.0;

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Thermal {
    pub cpu_c: Metric<f64>,
    pub zones: Vec<(String, f64)>,
    pub rejected_zones: Vec<String>,
}

pub fn interpret(samples: &[(String, f64)]) -> Thermal {
    let mut zones = Vec::new();
    let mut rejected_zones = Vec::new();
    for (name, kelvin) in samples {
        let c = kelvin - KELVIN_OFFSET;
        if (MIN_PLAUSIBLE_C..=MAX_PLAUSIBLE_C).contains(&c) {
            zones.push((name.clone(), c));
        } else {
            rejected_zones.push(name.clone());
        }
    }
    let cpu_c = zones
        .iter()
        .find(|(n, _)| n.to_ascii_lowercase().contains("cpu"))
        .map(|(_, c)| Metric::estimate(*c))
        .unwrap_or_else(|| Metric::unavailable("no plausible CPU thermal zone"));
    Thermal {
        cpu_c,
        zones,
        rejected_zones,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::metric::Provenance;

    #[test]
    fn rejects_zero_celsius_zones_and_marks_cpu_as_estimate() {
        let t = interpret(&[(r"\_tz.cpuz".into(), 354.0), (r"\_tz.pchz".into(), 273.0)]);
        assert_eq!(t.cpu_c.provenance, Provenance::Estimate);
        assert!((t.cpu_c.value.unwrap() - 80.85).abs() < 0.01);
        assert_eq!(t.rejected_zones, vec![r"\_tz.pchz".to_string()]);
    }

    #[test]
    fn missing_cpu_zone_is_unavailable_not_zero() {
        let t = interpret(&[(r"\_tz.gfxz".into(), 298.0)]);
        assert_eq!(t.cpu_c.value, None);
    }
}
