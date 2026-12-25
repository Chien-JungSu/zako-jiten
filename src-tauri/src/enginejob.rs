//! Windows：讓 VOICEVOX 引擎跟著 App 結束。
//! App 被強制關掉（工作管理員、安裝程式）時不會走到正常的結束流程，引擎會一直留在背景。
//! 引擎放進一個有名字的 Job Object，正式版與開發版（共用同一個引擎）各自拿著它的代號；
//! 最後一個代號關掉時系統才結束引擎。App 不管怎麼結束，系統都會關掉它的代號，
//! 所以只剩另一版在用時引擎會留著。使用者自己開的 VOICEVOX 不在這個 Job 裡，不受影響。

use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
use std::process::Child;

use windows::core::PCWSTR;
use windows::Win32::Foundation::HANDLE;
use windows::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

/// 兩版要用同一個名字；Local 表示只在同一個登入工作階段內共用。
const NAME: &str = "Local\\ZakoJitenVoicevoxEngine";

/// 丟掉就是放開代號：沒有別的 App 拿著時，引擎會跟著結束。
pub struct EngineJob(OwnedHandle);

impl EngineJob {
    /// 已經有就共用，沒有就建立。
    pub fn open() -> Option<Self> {
        let name: Vec<u16> = NAME.encode_utf16().chain([0]).collect();
        let mut info = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        unsafe {
            let job = CreateJobObjectW(None, PCWSTR(name.as_ptr())).ok()?;
            let owned = OwnedHandle::from_raw_handle(job.0);
            SetInformationJobObject(
                job,
                JobObjectExtendedLimitInformation,
                &info as *const _ as *const _,
                std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
            .ok()?;
            Some(Self(owned))
        }
    }

    pub fn attach(&self, child: &Child) -> bool {
        unsafe { AssignProcessToJobObject(HANDLE(self.0.as_raw_handle()), HANDLE(child.as_raw_handle())).is_ok() }
    }
}
