param([Parameter(Mandatory = $true)][int]$TargetPid)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public static class LongDayOpenFiles
{
    public sealed class Result
    {
        public string[] Names;
        public string[] Unresolved;
        public string[] Samples;
        public int Visited, Duplicated, Disk;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Entry
    {
        public IntPtr Handle;
        public uint Flags, ObjectType;
        public long CaptureTime;
        public uint Attributes, GrantedAccess, HandleCount, PointerCount, PagedPoolCharge, NonPagedPoolCharge;
        public long CreationTime;
        public ushort TypeNameLength;
        public IntPtr TypeName;
        public ushort ObjectNameLength;
        public IntPtr ObjectName;
        public ulong Data0, Data1, Data2, Data3, Data4, Data5;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInfo
    {
        public uint Attributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime, LastAccessTime, LastWriteTime;
        public uint VolumeSerialNumber, FileSizeHigh, FileSizeLow, NumberOfLinks, FileIndexHigh, FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inherit, int processId);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool DuplicateHandle(IntPtr source, IntPtr handle, IntPtr target, out IntPtr copy, uint access, bool inherit, uint options);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint GetFileType(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetFileInformationByHandle(IntPtr handle, out FileInfo info);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(IntPtr handle, StringBuilder path, uint length, uint flags);
    [DllImport("kernel32.dll")]
    private static extern uint PssCaptureSnapshot(IntPtr process, uint flags, uint contextFlags, out IntPtr snapshot);
    [DllImport("kernel32.dll")]
    private static extern uint PssFreeSnapshot(IntPtr process, IntPtr snapshot);
    [DllImport("kernel32.dll")]
    private static extern uint PssWalkMarkerCreate(IntPtr allocator, out IntPtr marker);
    [DllImport("kernel32.dll")]
    private static extern uint PssWalkMarkerFree(IntPtr marker);
    [DllImport("kernel32.dll")]
    private static extern uint PssWalkSnapshot(IntPtr snapshot, uint informationClass, IntPtr marker, out Entry entry, uint length);

    private static void Check(uint code, string action)
    {
        if (code != 0) throw new Win32Exception((int)code, action);
    }

    public static Result Read(int processId)
    {
        IntPtr process = OpenProcess(0x1440, false, processId);
        if (process == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error(), "OpenProcess");
        IntPtr snapshot = IntPtr.Zero, marker = IntPtr.Zero;
        try
        {
            Check(PssCaptureSnapshot(process, 0x0c, 0, out snapshot), "PssCaptureSnapshot");
            Check(PssWalkMarkerCreate(IntPtr.Zero, out marker), "PssWalkMarkerCreate");
            var names = new List<string>();
            var unresolved = new List<string>();
            var samples = new List<string>();
            int visited = 0, duplicated = 0, disk = 0;
            while (true)
            {
                Entry entry;
                uint code = PssWalkSnapshot(snapshot, 2, marker, out entry, (uint)Marshal.SizeOf(typeof(Entry)));
                if (code == 259) break;
                Check(code, "PssWalkSnapshot");
                visited++;
                string type = entry.TypeName == IntPtr.Zero ? "" : Marshal.PtrToStringUni(entry.TypeName, entry.TypeNameLength / 2).TrimEnd('\0');
                if (samples.Count < 20) samples.Add("handle=" + entry.Handle.ToInt64().ToString("x") + " flags=" + entry.Flags + " object=" + entry.ObjectType + " type=" + type);
                if (type.Length != 0 && !String.Equals(type, "File", StringComparison.OrdinalIgnoreCase)) continue;
                IntPtr copy;
                if (!DuplicateHandle(process, entry.Handle, GetCurrentProcess(), out copy, 0, false, 2))
                {
                    int error = Marshal.GetLastWin32Error();
                    if (error == 6) continue;
                    unresolved.Add("DuplicateHandle " + error + " (" + (type.Length == 0 ? "unknown type" : type) + ")");
                    continue;
                }
                try
                {
                    duplicated++;
                    uint fileType = GetFileType(copy);
                    if (fileType == 0)
                    {
                        int error = Marshal.GetLastWin32Error();
                        if (error != 0 && error != 6) unresolved.Add("GetFileType " + error);
                    }
                    if (fileType != 1) continue;
                    disk++;
                    FileInfo info;
                    if (!GetFileInformationByHandle(copy, out info))
                    {
                        unresolved.Add("GetFileInformationByHandle " + Marshal.GetLastWin32Error());
                        continue;
                    }
                    if ((info.Attributes & 0x10) != 0) continue;
                    var path = new StringBuilder(32768);
                    uint length = GetFinalPathNameByHandle(copy, path, (uint)path.Capacity, 0);
                    string name = length > 0 && length < path.Capacity ? path.ToString() :
                        entry.ObjectName == IntPtr.Zero ? "" : Marshal.PtrToStringUni(entry.ObjectName, entry.ObjectNameLength / 2);
                    names.Add(name.Length == 0 ? "<unnamed>" : Path.GetFileName(name));
                }
                finally { CloseHandle(copy); }
            }
            names.Sort(StringComparer.Ordinal);
            return new Result { Names = names.ToArray(), Unresolved = unresolved.ToArray(), Samples = samples.ToArray(), Visited = visited, Duplicated = duplicated, Disk = disk };
        }
        finally
        {
            try { if (marker != IntPtr.Zero) Check(PssWalkMarkerFree(marker), "PssWalkMarkerFree"); }
            finally
            {
                try { if (snapshot != IntPtr.Zero) Check(PssFreeSnapshot(GetCurrentProcess(), snapshot), "PssFreeSnapshot"); }
                finally { CloseHandle(process); }
            }
        }
    }
}
'@

$measurement = [LongDayOpenFiles]::Read($TargetPid)
$names = @($measurement.Names)
$unresolved = @($measurement.Unresolved)
$target = Get-Process -Id $TargetPid -ErrorAction Stop
$count = if ($unresolved.Count -eq 0) { $names.Count } else { $null }
@{ count = $count; names = $names; handles = $target.HandleCount; unresolved = $unresolved; samples = @($measurement.Samples); visited = $measurement.Visited; duplicated = $measurement.Duplicated; disk = $measurement.Disk } | ConvertTo-Json -Compress
