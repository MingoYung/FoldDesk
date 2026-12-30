using System;
using System.Windows.Forms;

namespace FoldDesk {
    /// <summary>
    /// STA clipboard helper for Fold Desk.exe to copy the implementation-generated
    /// Harness onboarding guide using the actual runtime install path.
    /// </summary>
    internal static class HarnessGuideClipboard {
        internal static string CurrentGuide() {
            return HarnessGuideText.BuildGuide(HarnessGuideText.ResolveInstalledCliPath());
        }

        internal static bool CopyCurrentGuide() {
            try {
                Clipboard.SetText(CurrentGuide(), TextDataFormat.UnicodeText);
                return true;
            } catch (Exception) {
                return false;
            }
        }
    }
}
