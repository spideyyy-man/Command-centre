use serde::Serialize;

#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(tag = "kind", content = "reason", rename_all = "snake_case")]
pub enum Provenance {
    /// Read directly from an OS counter.
    Measured,
    /// Calculated from measured values.
    Derived,
    /// An indirect reading that may not reflect the real quantity.
    Estimate,
    Unavailable(String),
}

/// A value that can never be mistaken for zero when missing.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Metric<T> {
    pub value: Option<T>,
    pub provenance: Provenance,
}

impl<T> Metric<T> {
    pub fn measured(value: T) -> Self {
        Self {
            value: Some(value),
            provenance: Provenance::Measured,
        }
    }
    pub fn derived(value: T) -> Self {
        Self {
            value: Some(value),
            provenance: Provenance::Derived,
        }
    }
    pub fn estimate(value: T) -> Self {
        Self {
            value: Some(value),
            provenance: Provenance::Estimate,
        }
    }
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            value: None,
            provenance: Provenance::Unavailable(reason.into()),
        }
    }
}
