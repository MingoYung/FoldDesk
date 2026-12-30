using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

namespace FoldDesk {
    // Keep Win32's sizable overlapped window, system menu, snapping and restore bounds.
    // Only its caption is replaced by the local WebView. Its resize frame remains outside
    // the child HWND so the browser cannot consume the eight physical resize hit targets.
    internal class ChromeWindow : Form {
        const int WM_NCCALCSIZE=0x83, WM_NCHITTEST=0x84, WM_GETMINMAXINFO=0x24;
        const int WM_NCLBUTTONDOWN=0xA1, WM_NCRBUTTONUP=0xA5, WM_SYSCOMMAND=0x112;
        const int WM_SHOWCHROMEMENU=0x8000+708;
        const int HTCLIENT=1, HTCAPTION=2, HTLEFT=10, HTRIGHT=11, HTTOP=12,
            HTTOPLEFT=13, HTTOPRIGHT=14, HTBOTTOM=15, HTBOTTOMLEFT=16, HTBOTTOMRIGHT=17;
        const int SC_SIZE=0xF000, SC_MOVE=0xF010, SC_MINIMIZE=0xF020, SC_MAXIMIZE=0xF030, SC_RESTORE=0xF120;
        const uint MONITOR_DEFAULTTONEAREST=2;
        const int SWP_FRAMECHANGED=0x20, SWP_NOSIZE=1, SWP_NOMOVE=2, SWP_NOZORDER=4, SWP_NOACTIVATE=0x10;
        bool nativeDrag;
        Size? requestedClient;

        [StructLayout(LayoutKind.Sequential)]
        struct Rect { public int Left, Top, Right, Bottom; }
        [StructLayout(LayoutKind.Sequential)]
        struct NativePoint { public int X, Y; }
        [StructLayout(LayoutKind.Sequential)]
        struct MinMax { public NativePoint Reserved, MaxSize, MaxPosition, MinTrackSize, MaxTrackSize; }
        [StructLayout(LayoutKind.Sequential)]
        struct MonitorInfo { public int Size; public Rect Monitor, Work; public uint Flags; }

        [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd,out Rect rect);
        [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd,out Rect rect);
        [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd,ref NativePoint point);
        [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hwnd);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd,uint mode);
        [DllImport("user32.dll")] static extern IntPtr MonitorFromRect(ref Rect rect,uint mode);
        [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern bool GetMonitorInfo(IntPtr monitor,ref MonitorInfo info);
        [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd,IntPtr after,int x,int y,int cx,int cy,uint flags);
        [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd,int msg,IntPtr wp,IntPtr lp);
        [DllImport("user32.dll")] static extern bool ReleaseCapture();
        [DllImport("user32.dll")] static extern IntPtr GetSystemMenu(IntPtr hwnd,bool revert);
        [DllImport("user32.dll")] static extern uint EnableMenuItem(IntPtr menu,uint item,uint flags);
        [DllImport("user32.dll")] static extern int TrackPopupMenuEx(IntPtr menu,uint flags,int x,int y,IntPtr hwnd,IntPtr options);
        [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr hwnd,int attr,ref int value,int size);

        internal bool NativeDrag { get { return nativeDrag; } }

        protected override CreateParams CreateParams {
            get {
                var settings=base.CreateParams;
                settings.Style &= ~0x00c00000; // Clear WS_CAPTION; retain THICKFRAME, SYSMENU, MIN/MAXBOX.
                return settings;
            }
        }

        protected override void SetClientSizeCore(int x,int y) {
            base.SetClientSizeCore(x,y);
            requestedClient=new Size(x,y);
            if(IsHandleCreated) ApplyRequestedClientSize();
        }

        protected override void OnLoad(EventArgs e) {
            ApplyRequestedClientSize();
            base.OnLoad(e);
        }

        void ApplyRequestedClientSize() {
            if(!requestedClient.HasValue || WindowState!=FormWindowState.Normal) return;
            // The managed Form computes its initial window size with a standard caption.
            // Correct the outer dimensions against this HWND's actual client at its own DPI.
            Rect client;
            if(!GetClientRect(Handle,out client)) return;
            var desired=requestedClient.Value;
            requestedClient=null;
            int dx=desired.Width-client.Right, dy=desired.Height-client.Bottom;
            if(dx!=0 || dy!=0) Size=new Size(Math.Max(1,Width+dx),Math.Max(1,Height+dy));
        }

        internal void ConfigureChrome(CoreWebView2 core) {
            // This is a pre-navigation setting. Older Evergreen runtimes must still start.
            try { core.Settings.IsNonClientRegionSupportEnabled=true; nativeDrag=true; }
            catch(NotImplementedException) { nativeDrag=false; }
            catch(NotSupportedException) { nativeDrag=false; }
            catch(InvalidCastException) { nativeDrag=false; }
            catch(COMException) { nativeDrag=false; }
        }

        protected override void OnHandleCreated(EventArgs e) {
            base.OnHandleCreated(e);
            // Older DWM versions safely decline custom caption color. Use the host surface
            // at the edge of the web content when the compositor draws the restored frame.
            int dark=1, color=ColorTranslator.ToWin32(BackColor);
            DwmSetWindowAttribute(Handle,20,ref dark,4);
            DwmSetWindowAttribute(Handle,35,ref color,4);
            SetWindowPos(Handle,IntPtr.Zero,0,0,0,0,SWP_NOMOVE|SWP_NOSIZE|SWP_NOZORDER|SWP_NOACTIVATE|SWP_FRAMECHANGED);
        }

        internal bool HandleChromeAction(string action) {
            switch(action) {
                case "windowMinimize": Command(SC_MINIMIZE); break;
                case "windowToggleMaximize": Command(IsZoomed(Handle)?SC_RESTORE:SC_MAXIMIZE); break;
                case "windowClose": Close(); break;
                case "windowDrag":
                    if(!nativeDrag && (Control.MouseButtons & MouseButtons.Left)!=0) {
                        ReleaseCapture();
                        PostMessage(Handle,WM_NCLBUTTONDOWN,new IntPtr(HTCAPTION),ScreenPoint(Cursor.Position));
                    }
                    break;
                case "windowMenu":
                    PostMessage(Handle,WM_SHOWCHROMEMENU,IntPtr.Zero,ScreenPoint(Cursor.Position)); break;
                default: return false;
            }
            return true;
        }

        void Command(int command) {
            PostMessage(Handle,WM_SYSCOMMAND,new IntPtr(command),IntPtr.Zero);
        }

        static IntPtr ScreenPoint(Point point) {
            return new IntPtr(unchecked((point.Y << 16) | (point.X & 0xffff)));
        }

        void ShowChromeMenu(IntPtr packed) {
            IntPtr menu=GetSystemMenu(Handle,false);
            if(menu==IntPtr.Zero) return;
            bool maximized=IsZoomed(Handle);
            EnableMenuItem(menu,SC_RESTORE,maximized?0u:1u);
            EnableMenuItem(menu,SC_MAXIMIZE,maximized?1u:0u);
            EnableMenuItem(menu,SC_SIZE,maximized?1u:0u);
            EnableMenuItem(menu,SC_MOVE,maximized?1u:0u);
            int cmd=TrackPopupMenuEx(menu,0x100|2,unchecked((short)packed.ToInt64()),
                unchecked((short)(packed.ToInt64()>>16)),Handle,IntPtr.Zero);
            if(cmd!=0) Command(cmd);
        }

        static int HitTest(IntPtr hwnd,IntPtr packed) {
            Rect window,client;
            var origin=new NativePoint();
            if(!GetWindowRect(hwnd,out window) || !GetClientRect(hwnd,out client) || !ClientToScreen(hwnd,ref origin))
                return HTCLIENT;
            int x=unchecked((short)packed.ToInt64()), y=unchecked((short)(packed.ToInt64()>>16));
            if(x<window.Left || x>=window.Right || y<window.Top || y>=window.Bottom) return HTCLIENT;
            bool left=x<origin.X, right=x>=origin.X+client.Right;
            bool top=y<origin.Y, bottom=y>=origin.Y+client.Bottom;
            if(top) return left?HTTOPLEFT:right?HTTOPRIGHT:HTTOP;
            if(bottom) return left?HTBOTTOMLEFT:right?HTBOTTOMRIGHT:HTBOTTOM;
            return left?HTLEFT:right?HTRIGHT:HTCLIENT;
        }

        protected override void WndProc(ref Message m) {
            if(m.Msg==WM_SHOWCHROMEMENU || (m.Msg==WM_NCRBUTTONUP && m.WParam==new IntPtr(HTCAPTION))) {
                ShowChromeMenu(m.LParam);
                m.Result=IntPtr.Zero;
                return;
            }
            if(m.Msg==WM_NCCALCSIZE && m.LParam!=IntPtr.Zero) {
                // The first RECT is the proposed outer bounds for both NCCALCSIZE forms.
                // Win32 calculates the current DPI's actual frame thickness on each edge.
                Rect outer=(Rect)Marshal.PtrToStructure(m.LParam,typeof(Rect));
                bool zoomed=IsZoomed(m.HWnd);
                base.WndProc(ref m);
                Rect client=(Rect)Marshal.PtrToStructure(m.LParam,typeof(Rect));
                client.Top=outer.Top+Math.Max(0,client.Left-outer.Left);
                if(zoomed) {
                    // On some shells a maximized overlapped window still has an invisible
                    // frame extending outside the monitor. Never lay WebView buttons in it.
                    var current=new MonitorInfo {Size=Marshal.SizeOf(typeof(MonitorInfo))};
                    if(GetMonitorInfo(MonitorFromRect(ref outer,MONITOR_DEFAULTTONEAREST),ref current)) {
                        client.Left=Math.Max(outer.Left,current.Work.Left);
                        client.Top=Math.Max(outer.Top,current.Work.Top);
                        client.Right=Math.Min(outer.Right,current.Work.Right);
                        client.Bottom=Math.Min(outer.Bottom,current.Work.Bottom);
                    }
                }
                Marshal.StructureToPtr(client,m.LParam,false);
                m.Result=IntPtr.Zero;
                return;
            }
            if(m.Msg==WM_NCHITTEST) {
                m.Result=new IntPtr(IsZoomed(m.HWnd)?HTCLIENT:HitTest(m.HWnd,m.LParam));
                return;
            }
            base.WndProc(ref m);
            if(m.Msg==WM_GETMINMAXINFO && m.LParam!=IntPtr.Zero) {
                // DefWindowProc preserves WinForms minimum/maximum tracking sizes. Anchor
                // maximization to the current monitor's work area, including left/top docks.
                var monitor=new MonitorInfo {Size=Marshal.SizeOf(typeof(MonitorInfo))};
                if(!GetMonitorInfo(MonitorFromWindow(m.HWnd,MONITOR_DEFAULTTONEAREST),ref monitor)) return;
                var limits=(MinMax)Marshal.PtrToStructure(m.LParam,typeof(MinMax));
                limits.MaxPosition.X=monitor.Work.Left-monitor.Monitor.Left;
                limits.MaxPosition.Y=monitor.Work.Top-monitor.Monitor.Top;
                limits.MaxSize.X=monitor.Work.Right-monitor.Work.Left;
                limits.MaxSize.Y=monitor.Work.Bottom-monitor.Work.Top;
                Marshal.StructureToPtr(limits,m.LParam,false);
                m.Result=IntPtr.Zero;
            }
        }
    }
}
