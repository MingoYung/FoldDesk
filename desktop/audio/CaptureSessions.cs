using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Runtime.InteropServices;

// IAudioSessionNotification. The callback only retains a reference to the new
// session. COM calls, state reads and cleanup happen on the watcher thread.
[ComVisible(true), Guid("641DD20B-4D41-49CC-ABA3-174B9477BB08"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface SessionCreated {
    [PreserveSig] int OnSessionCreated([MarshalAs(UnmanagedType.Interface)] Audio.Control control);
}

[ComVisible(true), ClassInterface(ClassInterfaceType.None)]
public sealed class CaptureSessions : SessionCreated, IDisposable {
    readonly ConcurrentQueue<Audio.Control> added=new ConcurrentQueue<Audio.Control>();
    readonly List<Audio.Control> controls=new List<Audio.Control>();
    volatile bool closed;
    const int MaxTracked=64;

    public int OnSessionCreated(Audio.Control control) {
        if(!closed && control!=null)added.Enqueue(control);
        return 0;
    }
    static void Release(Audio.Control control) {
        if(Marshal.IsComObject(control))Marshal.ReleaseComObject(control);
    }
    internal bool AnyActive() {
        Audio.Control control;
        while(added.TryDequeue(out control)){
            if(controls.Count==MaxTracked){Release(controls[0]);controls.RemoveAt(0);}
            controls.Add(control);
        }
        bool active=false;
        for(int i=controls.Count-1;i>=0;i--){
            int state;
            try{controls[i].State(out state);}
            catch(COMException){state=2;}
            catch(InvalidComObjectException){state=2;}
            if(state==1)active=true;
            if(state==2){Release(controls[i]);controls.RemoveAt(i);}
        }
        return active;
    }
    public void Dispose(){
        closed=true;
        Audio.Control c;
        while(added.TryDequeue(out c))Release(c);
        foreach(var control in controls)Release(control);
        controls.Clear();
    }
}
