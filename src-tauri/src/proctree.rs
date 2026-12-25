//! 結束本機 CLI 時連同它開的子程序一起結束。
//! npm 安裝的 CLI 在 Windows 是 `.cmd`（cmd.exe → node.exe），只結束外層時 node 會留在背景繼續生成、消耗額度。
//! Windows 用 Job Object（App 異常結束時系統也會一併收掉），Linux 用程序群組。

use tokio::process::{Child, Command};

pub struct ProcTree {
    #[cfg(windows)]
    job: Option<windows::Win32::Foundation::HANDLE>,
    #[cfg(target_os = "linux")]
    pgid: Option<i32>,
}

// HANDLE 是核心物件代號，可以在不同執行緒使用
#[cfg(windows)]
unsafe impl Send for ProcTree {}
#[cfg(windows)]
unsafe impl Sync for ProcTree {}

/// 啟動前的設定。
pub fn prepare(cmd: &mut Command) {
    #[cfg(target_os = "linux")]
    cmd.process_group(0);
    #[cfg(not(target_os = "linux"))]
    let _ = cmd;
}

impl ProcTree {
    /// 剛啟動時呼叫；之後開的子程序都算在內。
    pub fn attach(child: &Child) -> Self {
        #[cfg(windows)]
        {
            Self { job: child.raw_handle().and_then(|h| job_for(windows::Win32::Foundation::HANDLE(h as _))) }
        }
        #[cfg(target_os = "linux")]
        {
            Self { pgid: child.id().map(|p| p as i32) }
        }
        #[cfg(not(any(windows, target_os = "linux")))]
        {
            let _ = child;
            Self {}
        }
    }

    /// 正常結束：放開，不結束 CLI 另外留在背景的程序（例如自動更新）。
    #[allow(unused_mut)]
    pub fn release(mut self) {
        #[cfg(windows)]
        if let Some(job) = self.job.take() {
            set_kill_on_close(job, false);
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(job);
            }
        }
        #[cfg(target_os = "linux")]
        {
            self.pgid = None;
        }
    }
}

impl Drop for ProcTree {
    fn drop(&mut self) {
        #[cfg(windows)]
        if let Some(job) = self.job.take() {
            // 最後一個代號關掉時，系統結束整組程序
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(job);
            }
        }
        #[cfg(target_os = "linux")]
        if let Some(p) = self.pgid.take() {
            unsafe {
                libc::kill(-p, libc::SIGKILL);
            }
        }
    }
}

#[cfg(windows)]
fn job_for(process: windows::Win32::Foundation::HANDLE) -> Option<windows::Win32::Foundation::HANDLE> {
    use windows::Win32::System::JobObjects::{AssignProcessToJobObject, CreateJobObjectW};
    unsafe {
        let job = CreateJobObjectW(None, windows::core::PCWSTR::null()).ok()?;
        if !set_kill_on_close(job, true) || AssignProcessToJobObject(job, process).is_err() {
            let _ = windows::Win32::Foundation::CloseHandle(job);
            return None;
        }
        Some(job)
    }
}

#[cfg(windows)]
fn set_kill_on_close(job: windows::Win32::Foundation::HANDLE, on: bool) -> bool {
    use windows::Win32::System::JobObjects::{
        JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };
    let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
    if on {
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
    }
    unsafe {
        SetInformationJobObject(
            job,
            JobObjectExtendedLimitInformation,
            &info as *const _ as *const _,
            std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
        )
        .is_ok()
    }
}
