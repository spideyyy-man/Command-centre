//! GPU engine counters and adapter identification.

use serde::Serialize;
use std::collections::HashMap;
use std::ffi::c_void;

#[repr(C)]
#[derive(Clone, Copy, Default)]
struct AdapterInfo {
    handle: u32,
    luid_low: u32,
    luid_high: i32,
    sources: u32,
    precise: i32,
}

#[repr(C)]
struct EnumAdapters2 {
    count: u32,
    adapters: *mut AdapterInfo,
}

#[repr(C)]
struct QueryAdapterInfo {
    adapter: u32,
    kind: u32,
    data: *mut c_void,
    size: u32,
}

#[link(name = "gdi32")]
extern "system" {
    fn D3DKMTEnumAdapters2(args: *mut EnumAdapters2) -> i32;
    fn D3DKMTQueryAdapterInfo(args: *mut QueryAdapterInfo) -> i32;
}

const KMTQAITYPE_ADAPTERTYPE: u32 = 15;
const RENDER_SUPPORTED: u32 = 1 << 0;
const SOFTWARE_DEVICE: u32 = 1 << 2;
const INDIRECT_DISPLAY: u32 = 1 << 6;

/// PDH-formatted adapter id, e.g. `0x00000000_0x00012473`.
fn luid_key(high: i32, low: u32) -> String {
    format!("0x{:08x}_0x{low:08x}", high as u32)
}

/// Adapters that do real rendering: excludes virtual monitors and software devices.
pub fn render_adapters() -> Result<Vec<String>, String> {
    let mut adapters = [AdapterInfo::default(); 16];
    let mut args = EnumAdapters2 {
        count: adapters.len() as u32,
        adapters: adapters.as_mut_ptr(),
    };
    let status = unsafe { D3DKMTEnumAdapters2(&mut args) };
    if status < 0 {
        return Err(format!("D3DKMTEnumAdapters2 failed: 0x{status:08X}"));
    }
    let mut out = Vec::new();
    for a in &adapters[..args.count as usize] {
        let mut flags = 0u32;
        let mut q = QueryAdapterInfo {
            adapter: a.handle,
            kind: KMTQAITYPE_ADAPTERTYPE,
            data: &mut flags as *mut u32 as *mut c_void,
            size: 4,
        };
        let status = unsafe { D3DKMTQueryAdapterInfo(&mut q) };
        if status >= 0
            && flags & RENDER_SUPPORTED != 0
            && flags & (SOFTWARE_DEVICE | INDIRECT_DISPLAY) == 0
        {
            out.push(luid_key(a.luid_high, a.luid_low));
        }
    }
    out.sort();
    out.dedup();
    Ok(out)
}

#[derive(Debug, PartialEq)]
pub struct EngineInstance<'a> {
    pub pid: u64,
    pub adapter: &'a str,
    pub phys: &'a str,
    pub engine: &'a str,
    pub kind: &'a str,
}

/// Parses `pid_123_luid_0x0_0x1_phys_0_eng_0_engtype_3D`. The engine type can be empty.
pub fn parse_instance(name: &str) -> Option<EngineInstance<'_>> {
    let rest = name.strip_prefix("pid_")?;
    let (pid, rest) = rest.split_once("_luid_")?;
    let (adapter, rest) = rest.split_once("_phys_")?;
    let (phys, rest) = rest.split_once("_eng_")?;
    let (engine, kind) = rest.split_once("_engtype_")?;
    Some(EngineInstance {
        pid: pid.parse().ok()?,
        adapter,
        phys,
        engine,
        kind,
    })
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct GpuLoad {
    /// Engine instances that belonged to a render adapter. Zero means there was nothing to measure.
    pub instances: usize,
    /// Busiest engine on the render adapters, the way Windows reports GPU load.
    pub total_pct: f64,
    pub busiest_engine: String,
    pub per_process: HashMap<u64, f64>,
}

/// PDH writes the LUID hex in upper case (`0x000122EE`) while D3DKMT gives numbers we format in lower case.
fn on_render_adapter(adapters: &[String], adapter: &str) -> bool {
    adapters.is_empty() || adapters.iter().any(|a| a.eq_ignore_ascii_case(adapter))
}

/// Sums `GPU Adapter Memory` instances (`luid_0x..._phys_0`) on the render adapters.
/// None when no instance matched, so a missing counter is never shown as 0 bytes.
pub fn adapter_memory(rows: &[(String, f64)], adapters: &[String]) -> Option<f64> {
    let mut found = false;
    let mut sum = 0.0;
    for (name, value) in rows {
        let adapter = name
            .strip_prefix("luid_")
            .and_then(|r| r.split_once("_phys_"))
            .map(|(a, _)| a);
        if adapter.is_some_and(|a| on_render_adapter(adapters, a)) {
            found = true;
            sum += value;
        }
    }
    found.then_some(sum)
}

/// Engine utilisation is summed across processes per engine, then the busiest engine wins.
pub fn aggregate(samples: &[(String, f64)], adapters: &[String]) -> GpuLoad {
    let mut engines: HashMap<(&str, &str, &str, &str), f64> = HashMap::new();
    let mut per_process_engine: HashMap<(u64, &str, &str, &str), f64> = HashMap::new();
    let mut load = GpuLoad::default();
    for (name, value) in samples {
        let Some(i) = parse_instance(name) else {
            continue;
        };
        if !on_render_adapter(adapters, i.adapter) {
            continue;
        }
        load.instances += 1;
        *engines
            .entry((i.adapter, i.phys, i.engine, i.kind))
            .or_default() += value;
        *per_process_engine
            .entry((i.pid, i.adapter, i.phys, i.engine))
            .or_default() += value;
    }
    for ((_, _, engine, kind), value) in engines {
        if value > load.total_pct {
            load.total_pct = value.min(100.0);
            load.busiest_engine = if kind.is_empty() {
                format!("engine {engine}")
            } else {
                kind.to_string()
            };
        }
    }
    for ((pid, _, _, _), value) in per_process_engine {
        let slot = load.per_process.entry(pid).or_default();
        *slot = slot.max(value.min(100.0));
    }
    load
}

#[cfg(test)]
mod tests {
    use super::*;

    const REAL: &str = "0x00000000_0x00012473";
    fn s(pid: u64, adapter: &str, eng: u32, kind: &str, v: f64) -> (String, f64) {
        (
            format!("pid_{pid}_luid_{adapter}_phys_0_eng_{eng}_engtype_{kind}"),
            v,
        )
    }

    #[test]
    fn parses_instance_including_empty_engine_type() {
        let i = parse_instance("pid_55_luid_0x00000000_0x00012473_phys_0_eng_5_engtype_").unwrap();
        assert_eq!((i.pid, i.adapter, i.engine, i.kind), (55, REAL, "5", ""));
        assert_eq!(i.phys, "0");
        assert!(parse_instance("garbage").is_none());
    }

    #[test]
    fn total_is_busiest_engine_not_sum_of_engines() {
        let rows = [
            s(1, REAL, 0, "3D", 30.0),
            s(2, REAL, 0, "3D", 25.0),
            s(1, REAL, 1, "VideoDecode", 40.0),
        ];
        let g = aggregate(&rows, &[REAL.to_string()]);
        assert_eq!((g.total_pct, g.busiest_engine.as_str()), (55.0, "3D"));
        assert_eq!(
            g.per_process[&1], 40.0,
            "a process reports its busiest engine"
        );
    }

    #[test]
    fn virtual_adapters_are_excluded() {
        let rows = [
            s(1, "0x00000000_0x00012826", 0, "3D", 90.0),
            s(2, REAL, 0, "3D", 5.0),
        ];
        let g = aggregate(&rows, &[REAL.to_string()]);
        assert_eq!(g.total_pct, 5.0);
        assert!(!g.per_process.contains_key(&1));
    }

    #[test]
    fn adapter_ids_match_regardless_of_hex_case() {
        // Real PDH names carry upper-case hex; the D3DKMT-derived key is lower case.
        let rows = [s(1, "0x00000000_0x000122EE", 0, "3D", 13.0)];
        let g = aggregate(&rows, &["0x00000000_0x000122ee".to_string()]);
        assert_eq!((g.total_pct, g.instances), (13.0, 1));
        assert_eq!(g.per_process[&1], 13.0);
    }

    #[test]
    fn engines_on_different_physical_nodes_are_not_merged() {
        let rows = [
            (format!("pid_1_luid_{REAL}_phys_0_eng_0_engtype_3D"), 60.0),
            (format!("pid_2_luid_{REAL}_phys_1_eng_0_engtype_3D"), 70.0),
        ];
        assert_eq!(aggregate(&rows, &[]).total_pct, 70.0);
    }

    #[test]
    fn nothing_on_the_render_adapter_is_reported_as_no_instances() {
        let g = aggregate(
            &[s(1, "0x00000000_0x00012826", 0, "3D", 90.0)],
            &[REAL.into()],
        );
        assert_eq!(g.instances, 0);
    }

    #[test]
    fn adapter_memory_is_none_without_a_match_and_matches_any_hex_case() {
        let rows = [
            ("luid_0x00000000_0x000122EE_phys_0".to_string(), 1000.0),
            ("luid_0x00000000_0x000126C1_phys_0".to_string(), 8192.0),
        ];
        let real = ["0x00000000_0x000122ee".to_string()];
        assert_eq!(adapter_memory(&rows, &real), Some(1000.0));
        assert_eq!(
            adapter_memory(&rows, &["0x00000000_0x0000dead".to_string()]),
            None
        );
        assert_eq!(adapter_memory(&rows, &[]), Some(9192.0));
    }

    #[test]
    fn total_is_capped_at_100() {
        let g = aggregate(
            &[s(1, REAL, 0, "3D", 80.0), s(2, REAL, 0, "3D", 70.0)],
            &[REAL.to_string()],
        );
        assert_eq!(g.total_pct, 100.0);
    }
}
