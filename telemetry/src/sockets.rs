//! TCP and UDP sockets with their owning process.

use serde::Serialize;
use std::net::{IpAddr, Ipv4Addr, Ipv6Addr};
use windows_sys::Win32::NetworkManagement::IpHelper::{GetExtendedTcpTable, GetExtendedUdpTable};

const AF_INET: u32 = 2;
const AF_INET6: u32 = 23;
const TCP_TABLE_OWNER_PID_ALL: i32 = 5;
const UDP_TABLE_OWNER_PID: i32 = 1;
const ERROR_INSUFFICIENT_BUFFER: u32 = 122;
const TCP_LISTEN: u32 = 2;
const TCP_ESTABLISHED: u32 = 5;

#[derive(Serialize, Clone, Copy, Debug, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum BindScope {
    Loopback,
    AllInterfaces,
    SpecificAddress,
}

pub fn scope_of(ip: IpAddr) -> BindScope {
    // `::ffff:127.0.0.1` is the IPv4 loopback address in IPv6 form.
    let ip = ip.to_canonical();
    if ip.is_loopback() {
        BindScope::Loopback
    } else if ip.is_unspecified() {
        BindScope::AllInterfaces
    } else {
        BindScope::SpecificAddress
    }
}

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Listener {
    pub ip: IpAddr,
    pub port: u16,
    pub scope: BindScope,
    pub pid: u32,
}

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
pub struct SocketTable {
    pub listeners: Vec<Listener>,
    pub established: Vec<(u32, u32)>,
    pub udp_endpoints: usize,
}

fn u32_at(b: &[u8], o: usize) -> u32 {
    u32::from_le_bytes(b[o..o + 4].try_into().unwrap())
}
/// Ports are stored in network byte order in the first two bytes of a DWORD.
fn port_at(b: &[u8], o: usize) -> u16 {
    u16::from_be_bytes([b[o], b[o + 1]])
}
fn v6_at(b: &[u8], o: usize) -> IpAddr {
    let octets: [u8; 16] = b[o..o + 16].try_into().unwrap();
    IpAddr::V6(Ipv6Addr::from(octets))
}
fn v4_at(b: &[u8], o: usize) -> IpAddr {
    IpAddr::V4(Ipv4Addr::new(b[o], b[o + 1], b[o + 2], b[o + 3]))
}

fn rows(buf: &[u8], row_len: usize) -> impl Iterator<Item = &[u8]> {
    let declared = if buf.len() >= 4 {
        u32_at(buf, 0) as usize
    } else {
        0
    };
    buf.get(4..)
        .unwrap_or(&[])
        .chunks_exact(row_len)
        .take(declared)
}

fn add_tcp4(buf: &[u8], t: &mut SocketTable) {
    for r in rows(buf, 24) {
        add_tcp(t, u32_at(r, 0), v4_at(r, 4), port_at(r, 8), u32_at(r, 20));
    }
}
fn add_tcp6(buf: &[u8], t: &mut SocketTable) {
    for r in rows(buf, 56) {
        add_tcp(t, u32_at(r, 48), v6_at(r, 0), port_at(r, 20), u32_at(r, 52));
    }
}
fn add_tcp(t: &mut SocketTable, state: u32, ip: IpAddr, port: u16, pid: u32) {
    match state {
        TCP_LISTEN => t.listeners.push(Listener {
            ip,
            port,
            scope: scope_of(ip),
            pid,
        }),
        TCP_ESTABLISHED => match t.established.iter_mut().find(|(p, _)| *p == pid) {
            Some((_, n)) => *n += 1,
            None => t.established.push((pid, 1)),
        },
        _ => {}
    }
}

fn fetch(
    buffer: &mut Vec<u64>,
    call: impl Fn(*mut core::ffi::c_void, *mut u32) -> u32,
) -> Result<(), String> {
    loop {
        let mut size = (buffer.len() * 8) as u32;
        match call(buffer.as_mut_ptr() as _, &mut size) {
            0 => return Ok(()),
            ERROR_INSUFFICIENT_BUFFER => buffer.resize(size as usize / 8 + 64, 0),
            e => return Err(format!("socket table call failed: {e}")),
        }
    }
}

#[derive(Default)]
pub struct Reader {
    buffer: Vec<u64>,
}

impl Reader {
    pub fn read(&mut self) -> Result<SocketTable, String> {
        if self.buffer.is_empty() {
            self.buffer.resize(8 * 1024, 0);
        }
        let mut t = SocketTable::default();
        for af in [AF_INET, AF_INET6] {
            fetch(&mut self.buffer, |p, s| unsafe {
                GetExtendedTcpTable(p, s, 0, af, TCP_TABLE_OWNER_PID_ALL, 0)
            })?;
            let view = self.bytes();
            if af == AF_INET {
                add_tcp4(view, &mut t);
            } else {
                add_tcp6(view, &mut t);
            }
            fetch(&mut self.buffer, |p, s| unsafe {
                GetExtendedUdpTable(p, s, 0, af, UDP_TABLE_OWNER_PID, 0)
            })?;
            t.udp_endpoints += u32_at(self.bytes(), 0) as usize;
        }
        Ok(t)
    }

    fn bytes(&self) -> &[u8] {
        // SAFETY: u64 storage reinterpreted as bytes; the length is the allocation size.
        unsafe {
            std::slice::from_raw_parts(self.buffer.as_ptr() as *const u8, self.buffer.len() * 8)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tcp4_row(state: u32, ip: [u8; 4], port: u16, pid: u32) -> Vec<u8> {
        let mut r = vec![0u8; 24];
        r[0..4].copy_from_slice(&state.to_le_bytes());
        r[4..8].copy_from_slice(&ip);
        r[8..10].copy_from_slice(&port.to_be_bytes());
        r[20..24].copy_from_slice(&pid.to_le_bytes());
        r
    }

    #[test]
    fn parses_listeners_and_counts_established_per_pid() {
        let mut b = 3u32.to_le_bytes().to_vec();
        b.extend(tcp4_row(TCP_LISTEN, [127, 0, 0, 1], 3000, 11));
        b.extend(tcp4_row(TCP_LISTEN, [0, 0, 0, 0], 5173, 12));
        b.extend(tcp4_row(TCP_ESTABLISHED, [10, 0, 0, 5], 50000, 11));
        let mut t = SocketTable::default();
        add_tcp4(&b, &mut t);
        assert_eq!(t.listeners.len(), 2);
        assert_eq!((t.listeners[0].port, t.listeners[0].pid), (3000, 11));
        assert_eq!(t.listeners[0].scope, BindScope::Loopback);
        assert_eq!(t.listeners[1].scope, BindScope::AllInterfaces);
        assert_eq!(t.established, vec![(11, 1)]);
    }

    #[test]
    fn ignores_trailing_bytes_beyond_declared_rows() {
        let mut b = 1u32.to_le_bytes().to_vec();
        b.extend(tcp4_row(TCP_LISTEN, [127, 0, 0, 1], 80, 1));
        b.extend(vec![0xAB; 24]);
        let mut t = SocketTable::default();
        add_tcp4(&b, &mut t);
        assert_eq!(t.listeners.len(), 1);
    }

    #[test]
    fn classifies_ipv6_scope() {
        assert_eq!(scope_of("::1".parse().unwrap()), BindScope::Loopback);
        assert_eq!(scope_of("::".parse().unwrap()), BindScope::AllInterfaces);
        assert_eq!(
            scope_of("::ffff:127.0.0.1".parse().unwrap()),
            BindScope::Loopback
        );
        assert_eq!(
            scope_of("::ffff:0.0.0.0".parse().unwrap()),
            BindScope::AllInterfaces
        );
        assert_eq!(
            scope_of("192.168.1.9".parse().unwrap()),
            BindScope::SpecificAddress
        );
    }
}
