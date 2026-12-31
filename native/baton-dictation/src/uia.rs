//! The real element behind a guess: Windows UI Automation, searched inside the top-level window
//! under the model's point. A pointer lands on something that exists or says it could not check.
use crate::cover::{self, Cover, Hit, Way};
use serde_json::{json, Value};
use windows::Win32::Foundation::{POINT, RECT};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED};
use windows::Win32::System::Variant::{VARIANT, VT_BSTR};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationCondition, IUIAutomationElement, IUIAutomationElementArray,
    IUIAutomationExpandCollapsePattern, IUIAutomationInvokePattern, IUIAutomationSelectionItemPattern,
    IUIAutomationTogglePattern, IUIAutomationValuePattern, PropertyConditionFlags_IgnoreCase, TreeScope_Descendants,
    ExpandCollapseState_Collapsed, ExpandCollapseState_Expanded, ToggleState_Off, ToggleState_On,
    UIA_PaneControlTypeId, UIA_WindowControlTypeId, UIA_ButtonControlTypeId, UIA_CheckBoxControlTypeId,
    UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_ListControlTypeId, UIA_MenuItemControlTypeId,
    UIA_RadioButtonControlTypeId, UIA_TreeControlTypeId,
    UIA_AutomationIdPropertyId, UIA_BoundingRectanglePropertyId, UIA_ControlTypePropertyId, UIA_DataItemControlTypeId, UIA_DocumentControlTypeId,
    UIA_EditControlTypeId, UIA_ExpandCollapseExpandCollapseStatePropertyId, UIA_ExpandCollapsePatternId,
    UIA_HasKeyboardFocusPropertyId, UIA_InvokePatternId, UIA_IsEnabledPropertyId, UIA_IsOffscreenPropertyId,
    UIA_IsPasswordPropertyId, UIA_ListItemControlTypeId, UIA_LocalizedControlTypePropertyId, UIA_NamePropertyId,
    UIA_SelectionItemIsSelectedPropertyId, UIA_SelectionItemPatternId, UIA_TabItemControlTypeId, UIA_TextControlTypeId,
    UIA_ToggleToggleStatePropertyId, UIA_TogglePatternId, UIA_TreeItemControlTypeId, UIA_ValuePatternId,
    UIA_ValueValuePropertyId, IUIAutomationTextPattern, TextPatternRangeEndpoint_End, TextPatternRangeEndpoint_Start,
    TextUnit_Character, UIA_TextPatternId, UIA_FontSizeAttributeId, UIA_FontNameAttributeId, UIA_IsReadOnlyAttributeId,
};
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::Ole::SafeArrayDestroy;
use windows::core::{BOOL, BSTR};
use windows::Win32::Foundation::{HWND, LPARAM};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetAncestor, GetClassNameW, GetForegroundWindow, GetWindow, GetWindowTextW, GetWindowThreadProcessId,
    GetWindowLongW, IsWindow, IsWindowVisible, SetWindowPos, WindowFromPoint, GA_ROOT, GWL_EXSTYLE, GW_OWNER,
    HWND_NOTOPMOST, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, WS_EX_NOACTIVATE, WS_EX_TOPMOST,
};

const MAX_ELEMENTS: i32 = 4000;
const MIN_SIDE: i32 = 8;

/// Lowercase words, so "Export..." and "export" are the same name.
fn tokens(text: &str) -> Vec<String> {
    text.split(|c: char| !c.is_alphanumeric())
        .filter(|word| !word.is_empty())
        .map(str::to_lowercase)
        .collect()
}

/// How well an element's name fits the label: every label word present scores by how little else
/// the name holds. Zero is no match.
pub fn name_score(label: &str, name: &str) -> f32 {
    let wanted = tokens(label);
    let have = tokens(name);
    if wanted.is_empty() || have.is_empty() || !wanted.iter().all(|w| have.contains(w)) {
        return 0.0;
    }
    wanted.len() as f32 / have.len() as f32
}

fn centre(rect: &RECT) -> (f32, f32) {
    ((rect.left + rect.right) as f32 / 2.0, (rect.top + rect.bottom) as f32 / 2.0)
}

struct Snap {
    name: String,
    rect: RECT,
    offscreen: bool,
    kind: String,
    focused: bool,
    /// UIA control type id; 50020 is Text, which is never what a name should be pressed on.
    control: i32,
}

/// One cross-process fetch per element (cached) or five (live). Offscreen is true when unreadable.
unsafe fn snap(element: &IUIAutomationElement, cached: bool) -> Snap {
    if cached {
        Snap {
            name: element.CachedName().map(|n| n.to_string()).unwrap_or_default(),
            rect: element.CachedBoundingRectangle().unwrap_or_default(),
            offscreen: element.CachedIsOffscreen().map(|o| o.as_bool()).unwrap_or(true),
            kind: element.CachedLocalizedControlType().map(|k| k.to_string()).unwrap_or_default(),
            focused: element.CachedHasKeyboardFocus().map(|f| f.as_bool()).unwrap_or(false),
            control: element.CachedControlType().map(|c| c.0).unwrap_or(0),
        }
    } else {
        Snap {
            name: element.CurrentName().map(|n| n.to_string()).unwrap_or_default(),
            rect: element.CurrentBoundingRectangle().unwrap_or_default(),
            offscreen: element.CurrentIsOffscreen().map(|o| o.as_bool()).unwrap_or(true),
            kind: element.CurrentLocalizedControlType().map(|k| k.to_string()).unwrap_or_default(),
            focused: element.CurrentHasKeyboardFocus().map(|f| f.as_bool()).unwrap_or(false),
            control: element.CurrentControlType().map(|c| c.0).unwrap_or(0),
        }
    }
}

/// UFO reads every element's properties in one call (FindAllBuildCache); BATON_UIA_CACHE=0 is the old per-property path.
fn cache_on() -> bool {
    std::env::var("BATON_UIA_CACHE").map(|v| v != "0").unwrap_or(true)
}

unsafe fn descendants(automation: &IUIAutomation, root: &IUIAutomationElement, cached: bool) -> windows::core::Result<IUIAutomationElementArray> {
    search(automation, root, cached, false, &automation.ControlViewCondition()?)
}

/// Only the controls whose whole name is the label, filtered inside the provider: one small answer instead of every
/// element of a big window. A miss falls back to the scored search over everything.
unsafe fn named(automation: &IUIAutomation, root: &IUIAutomationElement, label: &str, cached: bool) -> windows::core::Result<IUIAutomationElementArray> {
    let name = automation.CreatePropertyConditionEx(UIA_NamePropertyId, &VARIANT::from(label), PropertyConditionFlags_IgnoreCase)?;
    let condition = automation.CreateAndCondition(&automation.ControlViewCondition()?, &name)?;
    search(automation, root, cached, false, &condition)
}

/// `rich` also caches what `detail` reads (values and states), which only the tree shows.
unsafe fn cache_request(automation: &IUIAutomation, rich: bool) -> windows::core::Result<IUIAutomationCacheRequest> {
    let request = automation.CreateCacheRequest()?;
    for property in [
        UIA_NamePropertyId,
        UIA_BoundingRectanglePropertyId,
        UIA_IsOffscreenPropertyId,
        UIA_LocalizedControlTypePropertyId,
        UIA_HasKeyboardFocusPropertyId,
        UIA_ControlTypePropertyId,
    ] {
        request.AddProperty(property)?;
    }
    if rich {
        for property in [
            UIA_IsEnabledPropertyId,
            UIA_IsPasswordPropertyId,
            UIA_ValueValuePropertyId,
            UIA_ToggleToggleStatePropertyId,
            UIA_ExpandCollapseExpandCollapseStatePropertyId,
            UIA_SelectionItemIsSelectedPropertyId,
        ] {
            request.AddProperty(property)?;
        }
        for pattern in [UIA_ValuePatternId, UIA_TogglePatternId, UIA_ExpandCollapsePatternId, UIA_SelectionItemPatternId] {
            request.AddPattern(pattern)?;
        }
    }
    Ok(request)
}

unsafe fn search(
    automation: &IUIAutomation,
    root: &IUIAutomationElement,
    cached: bool,
    rich: bool,
    condition: &IUIAutomationCondition,
) -> windows::core::Result<IUIAutomationElementArray> {
    if !cached {
        return root.FindAll(TreeScope_Descendants, condition);
    }
    root.FindAllBuildCache(TreeScope_Descendants, condition, &cache_request(automation, rich)?)
}

/// A value as one short line: control characters become spaces, and a long one keeps its start and its end (where
/// typing usually lands).
pub fn clip(value: &str) -> String {
    let flat: Vec<char> = value.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    if flat.len() <= 80 {
        return flat.into_iter().collect();
    }
    let head: String = flat[..40].iter().collect();
    let tail: String = flat[flat.len() - 40..].iter().collect();
    format!("{head} … {tail}")
}

/// A box whose name says it holds a secret (a PIN, one-time code, card or vault box is rarely marked as a password box).
pub fn secret_name(name: &str) -> bool {
    let words = tokens(name);
    let has = |w: &str| words.iter().any(|t| t == w);
    words.iter().any(|t| {
        t.starts_with("pass") || ["pin", "otp", "totp", "2fa", "mfa", "cvv", "cvc", "vault", "iban"].contains(&t.as_str())
    }) || (has("code") && ["security", "verification", "authentication", "recovery", "backup"].iter().any(|w| has(w)))
        || (has("card") && ["number", "credit", "debit"].iter().any(|w| has(w)))
}

/// What a control holds and how it stands: ` = "value"` (never a password box's, nor one named like a secret), then
/// its states.
unsafe fn detail(element: &IUIAutomationElement, cached: bool, name: &str) -> String {
    let mut out = String::new();
    let password = if cached { element.CachedIsPassword() } else { element.CurrentIsPassword() };
    if !password.map(|p| p.as_bool()).unwrap_or(true) && !secret_name(name) {
        let value = if cached {
            element.GetCachedPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CachedValue())
        } else {
            element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CurrentValue())
        };
        if let Ok(value) = value {
            let value = value.to_string();
            if !value.trim().is_empty() {
                out.push_str(&format!(" = \"{}\"", clip(&value)));
            }
        }
    }
    let toggle = if cached {
        element.GetCachedPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId).and_then(|p| p.CachedToggleState())
    } else {
        element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId).and_then(|p| p.CurrentToggleState())
    };
    match toggle {
        Ok(t) if t == ToggleState_On => out.push_str(" [checked]"),
        Ok(t) if t == ToggleState_Off => out.push_str(" [unchecked]"),
        Ok(_) => out.push_str(" [mixed]"),
        Err(_) => {}
    }
    let expand = if cached {
        element.GetCachedPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).and_then(|p| p.CachedExpandCollapseState())
    } else {
        element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId).and_then(|p| p.CurrentExpandCollapseState())
    };
    match expand {
        Ok(e) if e == ExpandCollapseState_Expanded => out.push_str(" [expanded]"),
        Ok(e) if e == ExpandCollapseState_Collapsed => out.push_str(" [collapsed]"),
        _ => {}
    }
    let selected = if cached {
        element.GetCachedPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId).and_then(|p| p.CachedIsSelected())
    } else {
        element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId).and_then(|p| p.CurrentIsSelected())
    };
    if selected.map(|s| s.as_bool()).unwrap_or(false) {
        out.push_str(" [selected]");
    }
    let enabled = if cached { element.CachedIsEnabled() } else { element.CurrentIsEnabled() };
    if !enabled.map(|e| e.as_bool()).unwrap_or(true) {
        out.push_str(" [disabled]");
    }
    out
}

/// The best-named element of `all` for the label, nearest the point among equals, and how many were read.
unsafe fn best_of(all: &IUIAutomationElementArray, label: &str, x: i32, y: i32, cached: bool) -> windows::core::Result<(Option<Found>, i32)> {
    let count = all.Length()?.min(MAX_ELEMENTS);
    let mut best: Option<(f32, Found)> = None;
    for i in 0..count {
        let Ok(element) = all.GetElement(i) else { continue };
        let s = snap(&element, cached);
        let score = name_score(label, &s.name);
        if score == 0.0 || s.offscreen {
            continue;
        }
        // A window's own 1 px title element has the right name and is nothing to point at.
        if s.rect.right - s.rect.left < MIN_SIDE || s.rect.bottom - s.rect.top < MIN_SIDE {
            continue;
        }
        let (cx, cy) = centre(&s.rect);
        let distance = ((cx - x as f32).powi(2) + (cy - y as f32).powi(2)).sqrt();
        // Name first; among equals the one nearest the model's point.
        // A display that shows "1" is not the button "1": static text ranks below any control of the same name.
        let rank = score * 10_000.0 - distance - if s.control == UIA_TextControlTypeId.0 { 5_000.0 } else { 0.0 };
        if best.as_ref().map(|(r, _)| rank > *r).unwrap_or(true) {
            best = Some((rank, Found { name: s.name, rect: s.rect, element }));
        }
    }
    Ok((best.map(|(_, f)| f), count))
}

struct Found {
    name: String,
    rect: RECT,
    element: IUIAutomationElement,
}

/// The element under the model's point, or an ancestor of it, when it carries the label.
unsafe fn at_point(automation: &IUIAutomation, label: &str, x: i32, y: i32) -> windows::core::Result<Option<Found>> {
    let walker = automation.ControlViewWalker()?;
    let mut element = automation.ElementFromPoint(POINT { x, y })?;
    for _ in 0..4 {
        let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        let rect = element.CurrentBoundingRectangle().unwrap_or_default();
        if name_score(label, &name) > 0.0 && rect.right - rect.left >= MIN_SIDE && rect.bottom - rect.top >= MIN_SIDE {
            return Ok(Some(Found { name, rect, element }));
        }
        // The top of the tree answers with no element, which is simply the end of the walk.
        let Ok(parent) = walker.GetParentElement(&element) else { break };
        element = parent;
    }
    Ok(None)
}

/// What is on top at a spot of the element when a click there would not reach it.
struct Covered {
    name: String,
    window: HWND,
    kind: Cover,
}

/// None when a click at `point` reaches the element (or the hit test cannot tell, which counts as reachable). `window`
/// is the top-level window the element was found in. `exact`: nothing inside the element counts either, for a spot
/// other than its centre, where a list row may hold a button of its own.
unsafe fn covered_at(automation: &IUIAutomation, element: &IUIAutomationElement, point: POINT, window: HWND, exact: bool) -> Option<Covered> {
    let under = GetAncestor(WindowFromPoint(point), GA_ROOT);
    let program = |w: HWND| {
        let mut pid = 0u32;
        GetWindowThreadProcessId(w, Some(&mut pid));
        pid
    };
    let covered = |name: String| {
        let mut class = [0u16; 64];
        let n = GetClassNameW(under, &mut class).max(0) as usize;
        let style = GetWindowLongW(under, GWL_EXSTYLE) as u32;
        let kind = cover::cover_of(&cover::Facts {
            exe: &crate::window_app(under.0 as isize).0,
            class: &String::from_utf16_lossy(&class[..n]),
            passive: style & WS_EX_TOPMOST.0 != 0 && style & WS_EX_NOACTIVATE.0 != 0,
            own: under.0.is_null() || under == window || popups_of(window).contains(&under),
        });
        Some(Covered { name, window: under, kind })
    };
    let whose = cover::whose(under.0 as isize, window.0 as isize, program(under) == program(window));
    if whose == cover::Under::Foreign {
        let mut title = [0u16; 256];
        let length = GetWindowTextW(under, &mut title).max(0) as usize;
        let name = String::from_utf16_lossy(&title[..length]);
        return covered(if name.trim().is_empty() { "another window".to_string() } else { name });
    }
    let walker = automation.ControlViewWalker().ok()?;
    let mut top = automation.ElementFromPoint(point).ok()?;
    let same = |a: &IUIAutomationElement, b: &IUIAutomationElement| automation.CompareElements(a, b).map(|b| b.as_bool()).unwrap_or(false);
    let related = |from: &IUIAutomationElement, to: &IUIAutomationElement| {
        let mut at = from.clone();
        for _ in 0..12 {
            if same(&at, to) {
                return true;
            }
            let Ok(parent) = walker.GetParentElement(&at) else { return false };
            at = parent;
        }
        false
    };
    let hit_of = |top: &IUIAutomationElement| {
        if exact {
            if same(top, element) { Hit::Inside } else { Hit::Unrelated }
        } else if related(top, element) {
            Hit::Inside
        } else if related(element, top) {
            Hit::Holder
        } else {
            Hit::Unrelated
        }
    };
    let mut hit = hit_of(&top);
    if hit == Hit::Unrelated {
        // Chromium answers a first hit test from cached boxes and the next from its precise one (how_a11y_works_3.md).
        std::thread::sleep(std::time::Duration::from_millis(60));
        if let Ok(again) = automation.ElementFromPoint(point) {
            hit = hit_of(&again);
            top = again;
        }
    }
    if !cover::covers(whose, hit) {
        return None;
    }
    let name = top.CurrentName().map(|n| n.to_string()).unwrap_or_default();
    covered(if name.is_empty() { "another control in that window".to_string() } else { name })
}

/// Gets to a covered control without a click: the ways of `cover::next`, looking again after each. Gives the spot to
/// click, or what is still in the way.
unsafe fn clear_way(automation: &IUIAutomation, element: &IUIAutomationElement, window: HWND, first: Covered) -> Result<(i32, i32), Covered> {
    let pause = |ms| std::thread::sleep(std::time::Duration::from_millis(ms));
    let middle = || {
        // A window brought forward may have been restored to another place, so where the control is is read again.
        let rect = element.CurrentBoundingRectangle().unwrap_or_default();
        let (x, y) = centre(&rect);
        (rect, POINT { x: x as i32, y: y as i32 })
    };
    let mut by = first;
    let mut tries = cover::Tries::default();
    while let Some(way) = tries.next(by.kind, by.window.0 as isize) {
        match way {
            Way::Front => {
                let _ = crate::capture::focus_window(window.0 as isize);
                raise(window);
                pause(150);
            }
            Way::Around => {
                let (r, _) = middle();
                let (w, h) = (r.right - r.left, r.bottom - r.top);
                for (fx, fy) in [(15, 50), (85, 50), (50, 20), (50, 80), (15, 20), (85, 20), (15, 80), (85, 80)] {
                    let spot = POINT { x: r.left + w * fx / 100, y: r.top + h * fy / 100 };
                    if w >= MIN_SIDE && h >= MIN_SIDE && covered_at(automation, element, spot, window, true).is_none() {
                        return Ok((spot.x, spot.y));
                    }
                }
            }
            Way::Wait => {
                for _ in 0..5 {
                    pause(300);
                    if covered_at(automation, element, middle().1, window, false).is_none() {
                        break;
                    }
                }
            }
            Way::Close => {
                close_notice(automation, by.window);
                pause(300);
            }
        }
        let (_, at) = middle();
        match covered_at(automation, element, at, window, false) {
            None => return Ok((at.x, at.y)),
            Some(still) => by = still,
        }
    }
    Err(by)
}

/// Puts a window above the others. Having the keyboard is not enough: Windows leaves a window that already has it where it
/// lies, also under one that was put on top without taking the keyboard. A window that stays on top by itself keeps that.
unsafe fn raise(window: HWND) {
    let always = GetWindowLongW(window, GWL_EXSTYLE) as u32 & WS_EX_TOPMOST.0 != 0;
    let keep = SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE;
    let _ = SetWindowPos(window, Some(HWND_TOPMOST), 0, 0, 0, 0, keep);
    if !always {
        let _ = SetWindowPos(window, Some(HWND_NOTOPMOST), 0, 0, 0, 0, keep);
    }
}

/// A notice's own close button, by the id Windows gives it in every language, pressed by its pattern.
unsafe fn close_notice(automation: &IUIAutomation, notice: HWND) {
    let Ok(root) = automation.ElementFromHandle(notice) else { return };
    for id in ["DismissButton", "CloseButton", "Close"] {
        let pressed = automation
            .CreatePropertyCondition(UIA_AutomationIdPropertyId, &VARIANT::from(BSTR::from(id)))
            .and_then(|c| root.FindFirst(TreeScope_Descendants, &c))
            .and_then(|b| b.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId))
            .and_then(|p| p.Invoke());
        if pressed.is_ok() {
            return;
        }
    }
}

/// The first visible top-level window whose title contains `title` (case-insensitive): a window to work on without
/// bringing it forward.
pub fn find_window(title: &str) -> Option<HWND> {
    struct Search {
        want: String,
        found: Option<HWND>,
    }
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        if !IsWindowVisible(hwnd).as_bool() {
            return BOOL(1);
        }
        let mut buf = [0u16; 256];
        let n = GetWindowTextW(hwnd, &mut buf).max(0) as usize;
        if String::from_utf16_lossy(&buf[..n]).to_lowercase().contains(&search.want) {
            search.found = Some(hwnd);
            return BOOL(0);
        }
        BOOL(1)
    }
    let mut search = Search { want: title.to_lowercase(), found: None };
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut Search as isize));
    }
    search.found
}

/// A control acted on by its own pattern, with no pointer and no focus change. Invoke on a list item opens it (a
/// double click), so items are only ever selected; None means a plain click is the right action.
unsafe fn act(element: &IUIAutomationElement) -> Option<&'static str> {
    let kind = element.CurrentControlType().map(|k| k.0).unwrap_or(0);
    if [UIA_ListItemControlTypeId, UIA_DataItemControlTypeId, UIA_TreeItemControlTypeId, UIA_TabItemControlTypeId]
        .iter()
        .any(|k| k.0 == kind)
    {
        let p = element.GetCurrentPatternAs::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId).ok()?;
        return p.Select().ok().map(|_| "select");
    }
    if let Ok(p) = element.GetCurrentPatternAs::<IUIAutomationInvokePattern>(UIA_InvokePatternId) {
        return p.Invoke().ok().map(|_| "invoke");
    }
    if let Ok(p) = element.GetCurrentPatternAs::<IUIAutomationTogglePattern>(UIA_TogglePatternId) {
        return p.Toggle().ok().map(|_| "toggle");
    }
    if let Ok(p) = element.GetCurrentPatternAs::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId) {
        return p.Expand().ok().map(|_| "expand");
    }
    // A text box is clicked to put the keyboard in it: its own focus does that without the pointer.
    if kind == UIA_EditControlTypeId.0 || kind == UIA_DocumentControlTypeId.0 {
        return element.SetFocus().ok().map(|_| "focus");
    }
    None
}

/// A click by position without the pointer: the control at the point, or the nearest of two ancestors that is not a
/// whole pane or window, acted on by its own pattern. found: false means only a real click can do it.
unsafe fn press_at(automation: &IUIAutomation, x: i32, y: i32) -> windows::core::Result<Value> {
    let walker = automation.ControlViewWalker()?;
    let mut element = automation.ElementFromPoint(POINT { x, y })?;
    for _ in 0..3 {
        let kind = element.CurrentControlType().map(|k| k.0).unwrap_or(0);
        if kind == UIA_PaneControlTypeId.0 || kind == UIA_WindowControlTypeId.0 {
            break;
        }
        if let Some(how) = act(&element) {
            let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
            let rect = element.CurrentBoundingRectangle().unwrap_or_default();
            return Ok(json!({
                "found": true, "name": name, "invoked": how,
                "x": (rect.left + rect.right) / 2, "y": (rect.top + rect.bottom) / 2,
                "state": detail(&element, false, &name).trim(),
            }));
        }
        let Ok(parent) = walker.GetParentElement(&element) else { break };
        element = parent;
    }
    Ok(json!({"found": false}))
}

/// Physical pixels in and out. `found: false` means the tree has no such element. `foreground`
/// searches the window with the keyboard, wherever the pointer is; otherwise the window under (x, y). `reference` is a
/// line number of the last tree instead of a label: found only while that control still has its name and place. `clear`:
/// a click follows, so what covers the control is got out of the way first (never together with `invoke`).
pub fn locate(label: &str, x: i32, y: i32, foreground: bool, window: Option<&str>, invoke: bool, clear: bool, reference: Option<(u64, usize)>) -> Result<Value, String> {
    if !invoke {
        return locate_here(label, x, y, foreground, window, false, clear, reference);
    }
    // Invoke can block while a modal dialog it opens is up, so it runs apart and is reported pending after two seconds.
    let (tx, rx) = std::sync::mpsc::channel();
    let (label_owned, window_owned) = (label.to_string(), window.map(str::to_string));
    std::thread::spawn(move || {
        let _ = tx.send(locate_here(&label_owned, x, y, foreground, window_owned.as_deref(), true, false, reference));
    });
    match rx.recv_timeout(std::time::Duration::from_millis(2000)) {
        Ok(done) => done,
        Err(_) => Ok(json!({"found": true, "name": label, "invoked": "pending"})),
    }
}

/// The listed control behind a line number of the numbered tree `tree`, or None when that tree is no longer the
/// last numbered one (another caller numbered a list since) or has no such line.
fn listed((tree, line): (u64, usize)) -> Option<(String, RECT, isize)> {
    let kept = LISTED.lock().ok()?;
    if kept.0 != tree {
        return None;
    }
    kept.1.get(line.checked_sub(1)?).map(|l| (l.name.clone(), l.rect, l.window))
}

/// The control found for a line number must still be where the line said, or it is another control of the same name.
fn same_place(listed: &RECT, found: &RECT) -> bool {
    let (x, y) = centre(found);
    x >= listed.left as f32 - 4.0 && x <= listed.right as f32 + 4.0 && y >= listed.top as f32 - 4.0 && y <= listed.bottom as f32 + 4.0
}

/// The window of the last numbered tree, while it is still open.
fn last_read() -> Option<HWND> {
    let window = HWND(LISTED.lock().ok()?.1.first()?.window as *mut _);
    unsafe { IsWindowVisible(window).as_bool() }.then_some(window)
}

fn locate_here(label: &str, x: i32, y: i32, foreground: bool, window: Option<&str>, invoke: bool, clear: bool, reference: Option<(u64, usize)>) -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    let cached = cache_on();
    let line = match reference {
        Some(n) => match listed(n) {
            Some(line) => Some(line),
            None => return Ok(json!({"found": false, "stale": true})),
        },
        None => None,
    };
    // No name and no line: the model clicked a point it saw, so the control there is pressed in place.
    if invoke && line.is_none() && label.trim().is_empty() {
        unsafe {
            let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
            let automation: IUIAutomation =
                CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
            return press_at(&automation, x, y).map_err(err);
        }
    }
    let (label, x, y) = match &line {
        Some((name, rect, _)) => (name.as_str(), centre(rect).0 as i32, centre(rect).1 as i32),
        None => (label, x, y),
    };
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let mut top = if let Some((_, _, listed_in)) = &line {
            let hwnd = HWND(*listed_in as *mut _);
            if !IsWindow(Some(hwnd)).as_bool() {
                return Ok(json!({"found": false, "stale": true}));
            }
            hwnd
        } else if let Some(title) = window {
            find_window(title).ok_or_else(|| format!("No window is titled like \"{title}\"."))?
        } else if foreground {
            GetForegroundWindow()
        } else {
            GetAncestor(WindowFromPoint(POINT { x, y }), GA_ROOT)
        };
        // 0x80040201 can come from the window or any one provider in it, and fails the whole
        // search, so ask for the element at the point instead.
        let search = |top: HWND| automation.ElementFromHandle(top).and_then(|root| {
            if let Ok((Some(found), count)) = named(&automation, &root, label, cached).and_then(|all| best_of(&all, label, x, y, cached)) {
                return Ok((Some(found), count));
            }
            descendants(&automation, &root, cached).and_then(|all| best_of(&all, label, x, y, cached))
        });
        let mut searched = search(top);
        // A window that came up in between took the keyboard: the control is in the one the model last read.
        if foreground && window.is_none() && line.is_none() && (invoke || clear) && !matches!(searched, Ok((Some(_), _))) {
            if let Some(read) = last_read().filter(|w| *w != top) {
                let there = search(read);
                if matches!(there, Ok((Some(_), _))) {
                    (searched, top) = (there, read);
                }
            }
        }
        let (found, count) = match searched {
            Ok(done) => done,
            Err(whole) => (
                at_point(&automation, label, x, y)
                    .map_err(|inner| format!("{whole}; at the point: {inner}"))?,
                1,
            ),
        };
        if let Some((_, rect, _)) = &line {
            if !found.as_ref().is_some_and(|f| same_place(rect, &f.rect)) {
                return Ok(json!({"found": false, "stale": true, "elements": count}));
            }
        }
        Ok(match found {
            Some(f) => {
                let mut out = json!({
                    "found": true, "name": f.name, "elements": count,
                    "x": (f.rect.left + f.rect.right) / 2, "y": (f.rect.top + f.rect.bottom) / 2,
                    "width": f.rect.right - f.rect.left, "height": f.rect.bottom - f.rect.top,
                });
                // A control acted on by its pattern needs no clear spot to click, so only a click can be covered.
                if invoke {
                    if let Some(how) = act(&f.element) {
                        out["invoked"] = json!(how);
                        // A press does not move the keyboard, so the control's own state is the evidence it worked.
                        out["state"] = json!(detail(&f.element, false, &f.name).trim());
                        return Ok(out);
                    }
                }
                let (cx, cy) = centre(&f.rect);
                if let Some(by) = covered_at(&automation, &f.element, POINT { x: cx as i32, y: cy as i32 }, top, false) {
                    match if clear { clear_way(&automation, &f.element, top, by) } else { Err(by) } {
                        Ok((x, y)) => {
                            out["x"] = json!(x);
                            out["y"] = json!(y);
                        }
                        Err(by) => {
                            out["covered_by"] = json!(by.name);
                            out["guarded"] = json!(by.kind == Cover::Guarded);
                        }
                    }
                }
                out
            }
            None => json!({"found": false, "elements": count}),
        })
    }
}

/// Text added to a box in a window by its UI Automation value, with no keyboard, clipboard or focus change: the box
/// with the keyboard in that window, else its first editable text box. It is added at the end of what the box holds.
pub fn set_value(window: &str, text: &str) -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let top = find_window(window).ok_or_else(|| format!("No window is titled like \"{window}\"."))?;
        let root = automation.ElementFromHandle(top).map_err(err)?;
        let all = descendants(&automation, &root, false).map_err(err)?;
        let count = all.Length().map_err(err)?.min(MAX_ELEMENTS);
        let mut pick: Option<(IUIAutomationValuePattern, String)> = None;
        for i in 0..count {
            let Ok(element) = all.GetElement(i) else { continue };
            let kind = element.CurrentControlType().map(|k| k.0).unwrap_or(0);
            if kind != UIA_EditControlTypeId.0 && kind != UIA_DocumentControlTypeId.0 {
                continue;
            }
            let Ok(value) = element.GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId) else { continue };
            if value.CurrentIsReadOnly().map(|r| r.as_bool()).unwrap_or(true) {
                continue;
            }
            let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
            // Never typed into, whoever asks: he types passwords, codes and card numbers himself.
            if element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(true) || secret_name(&name) {
                continue;
            }
            let focused = element.CurrentHasKeyboardFocus().map(|f| f.as_bool()).unwrap_or(false);
            if focused || pick.is_none() {
                pick = Some((value, name));
            }
            if focused {
                break;
            }
        }
        let Some((value, name)) = pick else { return Ok(json!({"set": false})) };
        let before = value.CurrentValue().map(|v| v.to_string()).unwrap_or_default();
        value.SetValue(&BSTR::from(format!("{before}{text}"))).map_err(err)?;
        Ok(json!({"set": true, "name": name}))
    }
}

/// A line of the last tree, so the model can name a control by its number: what it was called, where it was and in
/// which window. Plain data, so any command thread can read it.
struct Listed {
    name: String,
    rect: RECT,
    window: isize,
}

/// The last numbered tree: its id and its lines. Only a tree read for the model is numbered and kept, so an internal
/// read (a window check, a browser route) never renumbers what the model is looking at.
static LISTED: std::sync::Mutex<(u64, Vec<Listed>)> = std::sync::Mutex::new((0, Vec::new()));

/// The visible popups a window has open (menus, flyouts, owned dialogs): their own top-level windows on its thread.
fn popups_of(top: HWND) -> Vec<HWND> {
    struct Search {
        top: HWND,
        thread: u32,
        found: Vec<HWND>,
    }
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let search = &mut *(lparam.0 as *mut Search);
        if hwnd == search.top || !IsWindowVisible(hwnd).as_bool() || GetWindowThreadProcessId(hwnd, None) != search.thread {
            return BOOL(1);
        }
        let mut class = [0u16; 16];
        let n = GetClassNameW(hwnd, &mut class).max(0) as usize;
        let menu = String::from_utf16_lossy(&class[..n]) == "#32768";
        if menu || GetWindow(hwnd, GW_OWNER).map(|owner| owner == search.top).unwrap_or(false) {
            search.found.push(hwnd);
        }
        BOOL(1)
    }
    unsafe {
        let mut search = Search { top, thread: GetWindowThreadProcessId(top, None), found: Vec::new() };
        if search.thread != 0 {
            let _ = EnumWindows(Some(each), LPARAM(&mut search as *mut Search as isize));
        }
        search.found
    }
}

/// His open windows, front first, across every monitor: title and box in physical pixels, from the window list alone
/// (no UI Automation, so a hung app costs nothing). Tool windows, owned popups and cloaked (hidden UWP) windows are
/// left out.
fn open_windows(max: usize) -> Vec<Value> {
    use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowRect, IsIconic, WS_EX_TOOLWINDOW};
    unsafe extern "system" fn each(hwnd: HWND, lparam: LPARAM) -> BOOL {
        let found = &mut *(lparam.0 as *mut Vec<HWND>);
        found.push(hwnd);
        BOOL(1)
    }
    let mut all: Vec<HWND> = Vec::new();
    unsafe {
        let _ = EnumWindows(Some(each), LPARAM(&mut all as *mut Vec<HWND> as isize));
    }
    let mut out = Vec::new();
    for hwnd in all {
        if out.len() >= max {
            break;
        }
        unsafe {
            if !IsWindowVisible(hwnd).as_bool() || GetWindow(hwnd, GW_OWNER).is_ok_and(|o| !o.0.is_null()) {
                continue;
            }
            if GetWindowLongW(hwnd, GWL_EXSTYLE) as u32 & WS_EX_TOOLWINDOW.0 != 0 {
                continue;
            }
            let mut cloaked = 0u32;
            let size = std::mem::size_of::<u32>() as u32;
            if DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, &mut cloaked as *mut u32 as *mut _, size).is_ok() && cloaked != 0 {
                continue;
            }
            let mut title = [0u16; 256];
            let length = GetWindowTextW(hwnd, &mut title).max(0) as usize;
            let title = String::from_utf16_lossy(&title[..length]);
            let mut r = RECT::default();
            if title.trim().is_empty() || GetWindowRect(hwnd, &mut r).is_err() || r.right - r.left < MIN_SIDE || r.bottom - r.top < MIN_SIDE {
                continue;
            }
            out.push(json!({
                "title": clip(&title), "x": r.left, "y": r.top, "width": r.right - r.left, "height": r.bottom - r.top,
                "minimized": IsIconic(hwnd).as_bool(),
            }));
        }
    }
    out
}

/// What the keyboard's window and its open popups offer, one numbered line per named control with its value and
/// states: the agent reads this before it takes a screenshot, and clicks a line by its number with `locate`. No
/// coordinates leave here; the numbers stay in the sidecar until the next tree. `find` keeps only names that contain it.
pub fn tree(max: usize, window: Option<&str>, find: Option<&str>, numbered: bool) -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    let cached = cache_on();
    let want = find.map(|f| f.trim().to_lowercase()).filter(|f| !f.is_empty());
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let top = match window {
            Some(title) => find_window(title).ok_or_else(|| format!("No window is titled like \"{title}\"."))?,
            None => GetForegroundWindow(),
        };
        let root = automation.ElementFromHandle(top).map_err(err)?;
        let title = root.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        let (mut lines, mut listed, mut shown, mut read) = (Vec::new(), Vec::new(), 0usize, 0);
        let mut last = String::new();
        for hwnd in std::iter::once(top).chain(popups_of(top)) {
            let all = match automation.ElementFromHandle(hwnd).and_then(|r| search(&automation, &r, cached, true, &automation.ControlViewCondition()?)) {
                Ok(all) => all,
                Err(e) if hwnd == top => return Err(err(e)),
                Err(_) => continue,
            };
            let count = all.Length().map_err(err)?.min(MAX_ELEMENTS);
            read += count;
            for i in 0..count {
                let Ok(element) = all.GetElement(i) else { continue };
                let s = snap(&element, cached);
                let name = s.name.trim();
                if name.is_empty() || s.offscreen {
                    continue;
                }
                if s.rect.right - s.rect.left < MIN_SIDE || s.rect.bottom - s.rect.top < MIN_SIDE {
                    continue;
                }
                if want.as_ref().is_some_and(|w| !name.to_lowercase().contains(w)) {
                    continue;
                }
                let body = format!(
                    "{}: {}{}{}",
                    s.kind,
                    name.chars().take(80).collect::<String>(),
                    detail(&element, cached, &s.name),
                    if s.focused { " (focused)" } else { "" }
                );
                if body == last {
                    continue;
                }
                shown += 1;
                if lines.len() < max {
                    lines.push(if numbered { format!("[{}] {body}", lines.len() + 1) } else { body.clone() });
                    listed.push(Listed { name: s.name.clone(), rect: s.rect, window: hwnd.0 as isize });
                }
                last = body;
            }
        }
        let mut out = json!({"window": title, "controls": lines, "total": read, "shown": shown});
        // The plain read of the window he is using also says what else is open, and where, on every monitor.
        if window.is_none() && want.is_none() {
            out["windows"] = json!(open_windows(12));
        }
        if numbered {
            if let Ok(mut kept) = LISTED.lock() {
                let id = kept.0 + 1;
                *kept = (id, listed);
                out["tree"] = json!(id);
            }
        }
        Ok(out)
    }
}

/// Where the keyboard is now, as one cheap read after an action: the window's title and the focused control's line.
/// With `window`, that window and the control inside it that has the keyboard.
pub fn focus_state(window: Option<&str>) -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let top = match window {
            Some(title) => find_window(title).ok_or_else(|| format!("No window is titled like \"{title}\"."))?,
            None => GetForegroundWindow(),
        };
        let mut buf = [0u16; 256];
        let n = GetWindowTextW(top, &mut buf).max(0) as usize;
        let title = String::from_utf16_lossy(&buf[..n]);
        let request = cache_request(&automation, true).map_err(err)?;
        let focused = match window {
            None => automation.GetFocusedElementBuildCache(&request),
            Some(_) => automation.ElementFromHandle(top).and_then(|root| {
                let has = automation.CreatePropertyCondition(UIA_HasKeyboardFocusPropertyId, &VARIANT::from(true))?;
                root.FindFirstBuildCache(TreeScope_Descendants, &has, &request)
            }),
        };
        let (focus, secret) = match focused.ok() {
            Some(element) => {
                let s = snap(&element, true);
                let password = element.CachedIsPassword().map(|p| p.as_bool()).unwrap_or(true);
                let line = format!(
                    "{}: {}{}",
                    s.kind,
                    s.name.trim().chars().take(80).collect::<String>(),
                    detail(&element, true, &s.name)
                );
                (Some(line), password || secret_name(&s.name))
            }
            None => (None, false),
        };
        Ok(json!({"window": title, "handle": top.0 as isize, "focus": focus, "secret": secret}))
    }
}

/// A text longer than this is not counted, so Enter in it asks.
const COUNTED: i32 = 200_000;

/// The store package a window's process runs from, and whether it came from the store or with Windows. The system
/// answers this from the running process, so a file merely called notepad.exe has none.
fn package_of(window: HWND) -> Option<(String, bool)> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, ERROR_SUCCESS};
    use windows::Win32::Storage::Packaging::Appx::{
        GetPackageFamilyName, GetPackageFullName, GetStagedPackageOrigin, PackageOrigin, PackageOrigin_Inbox,
        PackageOrigin_Store,
    };
    use windows::Win32::System::Threading::{OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION};
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(window, Some(&mut pid));
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
        let (mut family, mut family_len) = ([0u16; 256], 256u32);
        let (mut full, mut full_len) = ([0u16; 256], 256u32);
        let read = GetPackageFamilyName(process, &mut family_len, Some(PWSTR(family.as_mut_ptr()))) == ERROR_SUCCESS
            && GetPackageFullName(process, &mut full_len, Some(PWSTR(full.as_mut_ptr()))) == ERROR_SUCCESS;
        let _ = CloseHandle(process);
        if !read {
            return None;
        }
        let mut origin = PackageOrigin::default();
        let known = GetStagedPackageOrigin(PCWSTR(full.as_ptr()), &mut origin) == ERROR_SUCCESS;
        let end = family.iter().position(|&c| c == 0).unwrap_or(family.len());
        Some((
            String::from_utf16_lossy(&family[..end]),
            known && (origin == PackageOrigin_Store || origin == PackageOrigin_Inbox),
        ))
    }
}

/// Whether that window, as `text_area` names it, has the keyboard right now.
pub fn in_front(window: &Value) -> bool {
    window.as_i64().is_some_and(|w| w != 0 && w == unsafe { GetForegroundWindow() }.0 as i64)
}

/// The text field with the keyboard: whose it is, whether anything is selected, how many lines, and its text (which
/// never leaves this process). What cannot be read is null, and null is never good enough for a key without a card.
pub fn text_area() -> Result<(Value, String), String> {
    let err = |e: windows::core::Error| e.to_string();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let top = GetForegroundWindow();
        let element = automation.GetFocusedElement().map_err(err)?;
        let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        if element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(true) || secret_name(&name) {
            return Err("a secret field".to_string());
        }
        let own = element.CurrentNativeWindowHandle().unwrap_or_default();
        // A dialog or a menu over the text has a window of its own in front.
        let inside = !own.is_invalid() && GetAncestor(own, GA_ROOT) == top && popups_of(top).is_empty();
        let many_lines = element.CurrentControlType().is_ok_and(|kind| kind == UIA_DocumentControlTypeId);
        let field = if inside && many_lines { element.CurrentClassName().ok().map(|c| c.to_string()) } else { None };
        let pattern: IUIAutomationTextPattern = element.GetCurrentPatternAs(UIA_TextPatternId).map_err(err)?;
        let selected = (|| -> windows::core::Result<Option<bool>> {
            let selection = pattern.GetSelection()?;
            if selection.Length()? != 1 {
                return Ok(None);
            }
            let range = selection.GetElement(0)?;
            let width = range.CompareEndpoints(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)?;
            Ok(Some(width != 0))
        })()
        .ok()
        .flatten();
        let text = pattern.DocumentRange().and_then(|all| all.GetText(COUNTED)).map_err(err)?.to_string();
        let counted = (text.encode_utf16().count() as i32) < COUNTED;
        let (package, store) = package_of(top).map_or((None, false), |(name, store)| (Some(name), store));
        Ok((
            json!({
                "window": top.0 as isize,
                "package": package,
                "store": store,
                "field": field,
                "selected": selected,
                "lines": if counted { Some(crate::new_line::lines(&text)) } else { None },
            }),
            text,
        ))
    }
}

/// The very box with the keyboard, and its key: its window and the id UI Automation gives that one element, never its
/// text. None when it is no single text box or will not say. Two boxes never share a key.
unsafe fn focused_box() -> Option<(IUIAutomationElement, String)> {
    let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    let automation: IUIAutomation = CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).ok()?;
    let top = GetForegroundWindow();
    let element = automation.GetFocusedElement().ok()?;
    if element.CurrentControlType().ok()? != UIA_EditControlTypeId {
        return None;
    }
    let array = element.GetRuntimeId().ok()?;
    if array.is_null() {
        return None;
    }
    let a = &*array;
    let ids = if a.rgsabound[0].cElements > 0 && !a.pvData.is_null() {
        std::slice::from_raw_parts(a.pvData as *const i32, a.rgsabound[0].cElements as usize)
            .iter()
            .map(|n| n.to_string())
            .collect::<Vec<_>>()
            .join(".")
    } else {
        String::new()
    };
    let _ = SafeArrayDestroy(array);
    // Read again: one taken from another window in between is nobody's.
    (!ids.is_empty() && GetForegroundWindow() == top).then(|| (element, format!("{}/{ids}", top.0 as isize)))
}

pub fn field_key() -> Option<String> {
    unsafe { focused_box().map(|(_, key)| key) }
}

/// Writes a secret into the box `asked` names, while the keyboard is still in it: into that element itself, with no
/// clipboard and no key, so whatever comes in front meanwhile gets nothing of it.
pub fn fill(asked: &str, text: &str) -> Result<(), String> {
    unsafe {
        let (element, _) = focused_box()
            .filter(|(_, key)| key == asked)
            .ok_or("The box with the keyboard is not the one it was asked for, so nothing was typed.")?;
        let value: IUIAutomationValuePattern = element
            .GetCurrentPatternAs(UIA_ValuePatternId)
            .map_err(|_| "This box can only be filled by hand, so nothing was typed.")?;
        if value.CurrentIsReadOnly().map(|r| r.as_bool()).unwrap_or(true) {
            return Err("This box can only be filled by hand, so nothing was typed.".to_string());
        }
        // Writing replaces what the box holds: only a password box may lose it, everything else must be empty.
        let hidden = element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(false);
        if !hidden && !value.CurrentValue().map(|v| v.is_empty()).unwrap_or(false) {
            return Err("There is already something in that box, so nothing was typed.".to_string());
        }
        value.SetValue(&BSTR::from(text)).map_err(|_| "The box did not take it, so nothing was typed.".to_string())
    }
}

/// The focused field is a password box or named like a secret: the rule `detail` keeps. A field that will not say
/// whether it is a password box counts as one. Runs on its own thread, with its own STA, never on the helper's loop.
pub fn focused_is_secret() -> bool {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation = match CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) {
            Ok(automation) => automation,
            Err(_) => return false,
        };
        let Ok(element) = automation.GetFocusedElement() else { return false };
        let password = element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(true);
        let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        password || secret_name(&name)
    }
}

/// The keyboard is on something that takes no typing: Explorer's or the desktop's icons, a list, a tree, a button. A
/// paste there does nothing (or pastes files), so the words go on the clipboard with a card instead. Anything that might
/// take text stays a box: an edit, a document, a text pattern, a writable value, a data item (a cell in Excel or
/// Sheets), and any pane, window or custom control, which is how editors that draw their own text show up, except the
/// shell's own desktop and taskbar panes (`shell_surface`).
pub fn focused_takes_no_text() -> bool {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation = match CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) {
            Ok(automation) => automation,
            Err(_) => return false,
        };
        let Ok(element) = automation.GetFocusedElement() else { return false };
        let kind = element.CurrentControlType().map(|k| k.0).unwrap_or(0);
        let class = element.CurrentClassName().map(|c| c.to_string()).unwrap_or_default();
        if crate::shell_surface(&class) {
            return true;
        }
        if let Ok(text) = element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId) {
            // A page only to read (a browser page, a PDF) says read-only; one holding a box anywhere answers "mixed".
            let read_only = text
                .DocumentRange()
                .and_then(|range| range.GetAttributeValue(UIA_IsReadOnlyAttributeId))
                .ok()
                .and_then(|v| bool::try_from(&v).ok());
            return read_only == Some(true);
        }
        let writable = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .and_then(|v| v.CurrentIsReadOnly())
            .is_ok_and(|read_only| !read_only.as_bool());
        !writable
            && [
                UIA_ListControlTypeId,
                UIA_ListItemControlTypeId,
                UIA_TreeControlTypeId,
                UIA_TreeItemControlTypeId,
                UIA_ButtonControlTypeId,
                UIA_MenuItemControlTypeId,
                UIA_TabItemControlTypeId,
                UIA_HyperlinkControlTypeId,
                UIA_ImageControlTypeId,
                UIA_CheckBoxControlTypeId,
                UIA_RadioButtonControlTypeId,
            ]
            .iter()
            .any(|t| t.0 == kind)
    }
}

/// The words either side of the caret in the focused field, as the desktop's PowerShell read did, without starting
/// PowerShell (300 ms or more) for each dictation. Null when the field does not say.
pub fn caret_context(chars: i32) -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let element = automation.GetFocusedElement().map_err(err)?;
        // A password box, or one named like a secret, is never read: the rule `detail` keeps.
        let password = element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(true);
        let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        if password || secret_name(&name) {
            return Ok(json!({"before": null, "after": null}));
        }
        let around = (|| -> windows::core::Result<Option<(String, String)>> {
            let pattern = element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)?;
            let selection = pattern.GetSelection()?;
            if selection.Length()? == 0 {
                return Ok(None);
            }
            let range = selection.GetElement(0)?;
            let before = range.Clone()?;
            before.MoveEndpointByRange(TextPatternRangeEndpoint_End, &range, TextPatternRangeEndpoint_Start)?;
            before.MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -chars)?;
            let after = range.Clone()?;
            after.MoveEndpointByRange(TextPatternRangeEndpoint_Start, &range, TextPatternRangeEndpoint_End)?;
            after.MoveEndpointByUnit(TextPatternRangeEndpoint_End, TextUnit_Character, chars)?;
            Ok(Some((before.GetText(chars)?.to_string(), after.GetText(chars)?.to_string())))
        })()
        .ok()
        .flatten();
        if let Some((before, after)) = around {
            return Ok(json!({"before": before, "after": after}));
        }
        // An empty field with no text pattern still says so through its value.
        let empty = element
            .GetCurrentPatternAs::<IUIAutomationValuePattern>(UIA_ValuePatternId)
            .and_then(|v| v.CurrentValue())
            .is_ok_and(|v| v.is_empty());
        Ok(if empty { json!({"before": "", "after": ""}) } else { json!({"before": null, "after": null}) })
    }
}

/// The first box of a text range, in physical screen pixels; the array is freed here.
unsafe fn first_box(array: *mut SAFEARRAY) -> Option<(f64, f64, f64, f64)> {
    if array.is_null() {
        return None;
    }
    let a = &*array;
    let found = if a.rgsabound[0].cElements >= 4 && !a.pvData.is_null() {
        let d = std::slice::from_raw_parts(a.pvData as *const f64, 4);
        Some((d[0], d[1], d[2], d[3]))
    } else {
        None
    };
    let _ = SafeArrayDestroy(array);
    found.filter(|b| b.3 > 0.0)
}

/// The caret's box, the field's box (physical px) and the font size (points, 0 when the field does not say), for
/// the words to be drawn where they will land. A password box, or one named like a secret, gives nothing.
/// A VARIANT's text when it holds a BSTR, else empty (a mixed-font range answers with the "mixed" object). Read by hand:
/// windows 0.61's `TryFrom<&VARIANT> for BSTR` needs the Com_StructuredStorage feature, which this crate leaves off.
fn variant_text(v: &VARIANT) -> String {
    unsafe {
        if v.Anonymous.Anonymous.vt == VT_BSTR {
            v.Anonymous.Anonymous.Anonymous.bstrVal.to_string()
        } else {
            String::new()
        }
    }
}

/// How many characters before the caret are looked at for right-to-left script.
const RTL_LOOK: i32 = 40;

pub fn caret_geometry() -> Result<Value, String> {
    let err = |e: windows::core::Error| e.to_string();
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
        let automation: IUIAutomation =
            CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER).map_err(err)?;
        let element = automation.GetFocusedElement().map_err(err)?;
        let password = element.CurrentIsPassword().map(|p| p.as_bool()).unwrap_or(true);
        let name = element.CurrentName().map(|n| n.to_string()).unwrap_or_default();
        if password || secret_name(&name) {
            return Ok(json!({"caret": null}));
        }
        let field = element.CurrentBoundingRectangle().map_err(err)?;
        let found = (|| -> windows::core::Result<Option<((f64, f64, f64, f64), f64, String, bool)>> {
            let pattern = element.GetCurrentPatternAs::<IUIAutomationTextPattern>(UIA_TextPatternId)?;
            let selection = pattern.GetSelection()?;
            if selection.Length()? == 0 {
                return Ok(None);
            }
            let range = selection.GetElement(0)?;
            let mut caret = first_box(range.GetBoundingRectangles()?);
            if caret.is_none() {
                // A collapsed caret has no box in most fields; the character before it does, and the caret is its right edge.
                let before = range.Clone()?;
                before.MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -1)?;
                caret = first_box(before.GetBoundingRectangles()?).map(|(x, y, w, h)| (x + w, y, 0.0, h));
            }
            let Some(caret) = caret else { return Ok(None) };
            let size = range.GetAttributeValue(UIA_FontSizeAttributeId).ok().and_then(|v| f64::try_from(&v).ok()).unwrap_or(0.0);
            // Only whether the words before the caret run right to left leaves here, never the words.
            let rtl = (|| -> windows::core::Result<bool> {
                let before = range.Clone()?;
                before.MoveEndpointByUnit(TextPatternRangeEndpoint_Start, TextUnit_Character, -RTL_LOOK)?;
                Ok(crate::has_rtl(&before.GetText(RTL_LOOK)?.to_string()))
            })()
            .unwrap_or(false);
            let font = range.GetAttributeValue(UIA_FontNameAttributeId).map(|v| variant_text(&v)).unwrap_or_default();
            Ok(Some((caret, size, font, rtl)))
        })()
        .ok()
        .flatten();
        let Some(((x, y, w, h), size, font, rtl)) = found else { return Ok(json!({"caret": null})) };
        Ok(json!({
            "caret": {"x": x, "y": y, "width": w, "height": h},
            "field": {"x": field.left, "y": field.top, "width": field.right - field.left, "height": field.bottom - field.top},
            "fontPt": size,
            "fontName": font,
            "rtl": rtl,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::{clip, in_front, listed, name_score, secret_name, Listed, LISTED};
    use windows::Win32::Foundation::RECT;

    #[test]
    fn only_the_window_in_front_is_in_front() {
        let now = unsafe { super::GetForegroundWindow() }.0 as i64;
        for wrong in [serde_json::json!(null), serde_json::json!(0), serde_json::json!(now + 1)] {
            assert!(!in_front(&wrong), "{wrong}");
        }
        assert_eq!(in_front(&serde_json::json!(now)), now != 0);
    }

    #[test]
    fn a_line_number_holds_only_for_the_tree_that_gave_it() {
        *LISTED.lock().unwrap() = (7, vec![Listed { name: "Save".into(), rect: RECT::default(), window: 1 }]);
        assert_eq!(listed((7, 1)).map(|l| l.0), Some("Save".to_string()));
        assert!(listed((6, 1)).is_none());
        assert!(listed((7, 2)).is_none());
        assert!(listed((7, 0)).is_none());
    }

    #[test]
    fn boxes_named_like_secrets_hide_their_value() {
        assert!(secret_name("Password"));
        assert!(secret_name("Enter PIN"));
        assert!(secret_name("OTP code"));
        assert!(secret_name("CVV"));
        assert!(secret_name("Card number"));
        assert!(secret_name("Verification code"));
        assert!(secret_name("2FA"));
        assert!(secret_name("Vault"));
        assert!(!secret_name("Add a card"));
        assert!(!secret_name("Source code"));
        assert!(!secret_name("Shopping list"));
        assert!(!secret_name("Spinner"));
        assert!(!secret_name("File name"));
    }

    #[test]
    fn a_long_value_keeps_its_start_and_end_on_one_line() {
        assert_eq!(clip("a\r\nb"), "a  b");
        let long = format!("{}{}", "x".repeat(60), "y".repeat(60));
        assert_eq!(clip(&long), format!("{} … {}", "x".repeat(40), "y".repeat(40)));
    }

    #[test]
    fn matches_whole_words_and_prefers_the_tighter_name() {
        assert_eq!(name_score("export", "Important"), 0.0);
        assert!(name_score("export", "Export") > name_score("export", "Export as PDF"));
        assert!(name_score("Export button", "Export") == 0.0);
    }
}
