using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

// A non-inheritable kill-on-close job. No child can run before assignment.
public sealed class IsolatedJob : IDisposable
{
    [StructLayout(LayoutKind.Sequential)]
    struct Limits
    {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public Limits Basic;
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Accounting
    {
        public long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
        public uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct Startup
    {
        public uint Size;
        public IntPtr Reserved, Desktop, Title;
        public uint X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        public ushort Show, ReservedSize;
        public IntPtr Reserved2, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInfo
    {
        public IntPtr Process, Thread;
        public uint ProcessId, ThreadId;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObject(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr OpenJobObject(uint access, bool inherit, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits limits, uint size);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out Accounting accounting, uint size, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcess(string application, StringBuilder command, IntPtr processAttributes,
        IntPtr threadAttributes, bool inherit, uint flags, IntPtr environment, string cwd,
        ref Startup startup, out ProcessInfo info);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateDirectory(string path, IntPtr attributes);

    IntPtr job, child;

    // Throw with the OS diagnostic before another native call changes it.
    static void Require(bool success, string operation)
    {
        if (!success) throw new Win32Exception(Marshal.GetLastWin32Error(), operation + ": " + new Win32Exception().Message);
    }

    // Create a new directory atomically; an existing directory is a failure.
    public static void CreateRunDirectory(string path)
    {
        Require(CreateDirectory(path, IntPtr.Zero), "Create fresh run directory " + path);
    }

    // Create an empty job without breakaway permissions or an inheritable handle.
    public IsolatedJob(string name)
    {
        job = CreateJobObject(IntPtr.Zero, name);
        Require(job != IntPtr.Zero, "Create job");
        int error = Marshal.GetLastWin32Error();
        try
        {
            if (error == 183) throw new InvalidOperationException("Job already exists");
            var limits = new ExtendedLimits();
            limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            Require(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)), "Set kill-on-close");
        }
        catch { Dispose(); throw; }
    }

    // Start the inner launcher suspended, then assign it before resuming any code.
    public int Start(string executable, string command, string cwd)
    {
        var startup = new Startup();
        startup.Size = (uint)Marshal.SizeOf(startup);
        ProcessInfo info;
        Require(CreateProcess(executable, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero,
            true, 4, IntPtr.Zero, cwd, ref startup, out info), "Create suspended launcher");
        child = info.Process;
        try
        {
            Require(AssignProcessToJobObject(job, child), "Assign suspended launcher to isolated job");
            Require(ResumeThread(info.Thread) != uint.MaxValue, "Resume isolated launcher");
            return (int)info.ProcessId;
        }
        catch
        {
            TerminateProcess(child, 1);
            WaitForSingleObject(child, 5000);
            throw;
        }
        finally { CloseHandle(info.Thread); }
    }

    // Check membership in this particular job, not just any ancestor job.
    public static bool Contains(string name, int pid)
    {
        IntPtr handle = OpenJobObject(4, false, name); // JOB_OBJECT_QUERY
        if (handle == IntPtr.Zero) return false;
        try
        {
            IntPtr process = OpenProcess(0x1000, false, pid);
            if (process == IntPtr.Zero) return false;
            try
            {
                bool member;
                return IsProcessInJob(process, handle, out member) && member;
            }
            finally { CloseHandle(process); }
        }
        finally { CloseHandle(handle); }
    }

    // Wait for the retained child handle (never a potentially reused PID).
    public bool Wait(uint milliseconds)
    {
        uint result = WaitForSingleObject(child, milliseconds);
        Require(result == 0 || result == 258, "Wait for isolated launcher");
        return result == 0;
    }

    // Read the exit status of the retained child.
    public int ExitCode()
    {
        uint code;
        Require(GetExitCodeProcess(child, out code), "Read launcher exit code");
        return (int)code;
    }

    // Count all descendants, including grandchildren whose parent has exited.
    public uint ActiveProcesses()
    {
        Accounting accounting;
        Require(QueryInformationJobObject(job, 1, out accounting, (uint)Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero), "Query job");
        return accounting.ActiveProcesses;
    }

    // Terminate remaining descendants as a unit.
    public void Terminate()
    {
        Require(TerminateJobObject(job, 1), "Terminate isolated job");
    }

    // Closing the last job handle also kills any descendants after an abrupt exit.
    public void Dispose()
    {
        if (child != IntPtr.Zero) { CloseHandle(child); child = IntPtr.Zero; }
        if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
    }
}
