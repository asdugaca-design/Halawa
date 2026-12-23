use serde::Serialize;
use std::io::Write;
use std::net::{SocketAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct DesktopRuntimeInfo {
    platform: String,
    arch: String,
    app_version: String,
}

#[tauri::command]
fn get_desktop_runtime_info() -> DesktopRuntimeInfo {
    DesktopRuntimeInfo {
        platform: std::env::consts::OS.to_string(),
        arch: std::env::consts::ARCH.to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
    }
}

/// Sends raw ESC/POS, TSPL, or ZPL bytes directly to a network thermal printer (default TCP 9100).
/// Zero browser CORS/Mixed-Content restrictions and <5ms latency.
#[tauri::command]
fn print_raw_tcp(ip: String, port: u16, data: Vec<u8>) -> Result<(), String> {
    let target = format!("{}:{}", ip.trim(), port);
    let addrs: Vec<SocketAddr> = target
        .to_socket_addrs()
        .map_err(|e| format!("عنوان الطابعة غير صالح ({target}): {e}"))?
        .collect();
    let addr = addrs
        .first()
        .ok_or_else(|| format!("تعذر تحليل عنوان الطابعة: {target}"))?;

    let mut stream = TcpStream::connect_timeout(addr, Duration::from_secs(4))
        .map_err(|e| format!("تعذر الاتصال بطابعة الشبكة ({target}): {e}"))?;
    let _ = stream.set_write_timeout(Some(Duration::from_secs(6)));
    stream
        .write_all(&data)
        .map_err(|e| format!("فشل إرسال البيانات للطابعة: {e}"))?;
    stream
        .flush()
        .map_err(|e| format!("فشل إنهاء الطباعة: {e}"))?;
    Ok(())
}

/// Sends standard ESC/POS cash-drawer kick pulse (ESC p 0 25 250) directly over TCP.
#[tauri::command]
fn open_cash_drawer_tcp(ip: String, port: u16) -> Result<(), String> {
    let kick_bytes: Vec<u8> = vec![0x1B, 0x70, 0x00, 0x19, 0xFA];
    print_raw_tcp(ip, port, kick_bytes)
}

#[cfg(target_os = "windows")]
mod win_raw_print {
    use std::ffi::c_void;
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::process::CommandExt;
    use std::process::Command;

    const CREATE_NO_WINDOW: u32 = 0x08000000;

    #[repr(C)]
    struct DocInfo1W {
        p_doc_name: *const u16,
        p_output_file: *const u16,
        p_datatype: *const u16,
    }

    #[link(name = "winspool")]
    extern "system" {
        fn OpenPrinterW(
            p_printer_name: *const u16,
            ph_printer: *mut *mut c_void,
            p_default: *const c_void,
        ) -> i32;
        fn StartDocPrinterW(
            h_printer: *mut c_void,
            level: u32,
            p_doc_info: *const DocInfo1W,
        ) -> u32;
        fn StartPagePrinter(h_printer: *mut c_void) -> i32;
        fn WritePrinter(
            h_printer: *mut c_void,
            p_buf: *const u8,
            cb_buf: u32,
            pc_written: *mut u32,
        ) -> i32;
        fn EndPagePrinter(h_printer: *mut c_void) -> i32;
        fn EndDocPrinter(h_printer: *mut c_void) -> i32;
        fn ClosePrinter(h_printer: *mut c_void) -> i32;
    }

    fn to_wide_null(s: &str) -> Vec<u16> {
        std::ffi::OsStr::new(s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect()
    }

    pub fn list_printers() -> Result<Vec<String>, String> {
        let out = Command::new("powershell")
            .creation_flags(CREATE_NO_WINDOW)
            .args([
                "-NoProfile",
                "-NonInteractive",
                "-Command",
                "Get-Printer | Select-Object -ExpandProperty Name",
            ])
            .output()
            .map_err(|e| format!("تعذر قراءة طابعات النظام: {e}"))?;

        let stdout = String::from_utf8_lossy(&out.stdout);
        let printers: Vec<String> = stdout
            .lines()
            .map(|l| l.trim().to_string())
            .filter(|l| !l.is_empty())
            .collect();
        Ok(printers)
    }

    pub fn print_raw(printer_name: &str, data: &[u8]) -> Result<(), String> {
        let target_name = if printer_name.trim().is_empty() {
            list_printers()?
                .into_iter()
                .next()
                .ok_or_else(|| "لم يتم العثور على طابعة مثبتة في Windows.".to_string())?
        } else {
            printer_name.trim().to_string()
        };

        let w_name = to_wide_null(&target_name);
        let w_doc = to_wide_null("Halawa POS Raw Job");
        let w_raw = to_wide_null("RAW");

        unsafe {
            let mut handle: *mut c_void = std::ptr::null_mut();
            if OpenPrinterW(w_name.as_ptr(), &mut handle, std::ptr::null()) == 0 {
                return Err(format!("تعذر فتح طابعة Windows: {target_name}"));
            }

            let doc_info = DocInfo1W {
                p_doc_name: w_doc.as_ptr(),
                p_output_file: std::ptr::null(),
                p_datatype: w_raw.as_ptr(),
            };

            let job_id = StartDocPrinterW(handle, 1, &doc_info);
            if job_id == 0 {
                ClosePrinter(handle);
                return Err(format!("فشل بدء مهمة طباعة RAW على {target_name}"));
            }

            let mut result = Ok(());
            if StartPagePrinter(handle) != 0 {
                let mut written: u32 = 0;
                if WritePrinter(handle, data.as_ptr(), data.len() as u32, &mut written) == 0 {
                    result = Err(format!("فشل إرسال البيانات لطابعة {target_name}"));
                }
                EndPagePrinter(handle);
            } else {
                result = Err(format!("فشل تهيئة صفحة الطباعة على {target_name}"));
            }

            EndDocPrinter(handle);
            ClosePrinter(handle);
            result
        }
    }
}

#[tauri::command]
fn list_system_printers() -> Result<Vec<String>, String> {
    #[cfg(target_os = "windows")]
    {
        win_raw_print::list_printers()
    }
    #[cfg(not(target_os = "windows"))]
    {
        Ok(vec![])
    }
}

#[tauri::command]
fn print_raw_windows_printer(printer_name: String, data: Vec<u8>) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    {
        win_raw_print::print_raw(&printer_name, &data)
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (printer_name, data);
        Err("WinSpool RAW printing is supported on Windows hosts.".to_string())
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .invoke_handler(tauri::generate_handler![
            get_desktop_runtime_info,
            list_system_printers,
            print_raw_tcp,
            open_cash_drawer_tcp,
            print_raw_windows_printer
        ])
        .run(tauri::generate_context!())
        .expect("error while running Halawa POS Desktop (Tauri)");
}
