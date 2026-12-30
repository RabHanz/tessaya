//! Whether a click meant for a control would land on something else, and what to do about it. Judged here, away from
//! Windows, so it is tested on every machine; `uia.rs` reads the facts and takes the steps.

/// How what is under a point relates to the element meant to be clicked there.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Hit {
    /// The element, or something inside it.
    Inside,
    /// Something that holds the element: a coarse hit test (Chrome's tab strip answers for its buttons).
    Holder,
    Unrelated,
}

/// Whose window the mouse would reach at that point.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Under {
    Window,
    /// Another window of the same program: its open menu, list, suggestions or dialog, or a second main window.
    SameProgram,
    Foreign,
}

pub fn whose(under: isize, window: isize, same_program: bool) -> Under {
    if under == 0 || under == window {
        Under::Window
    } else if same_program {
        Under::SameProgram
    } else {
        Under::Foreign
    }
}

/// Another program's window always covers. In the program's own menu or dialog the element must be there itself: an
/// open menu still covers the control beneath it.
pub fn covers(under: Under, hit: Hit) -> bool {
    under == Under::Foreign || hit == Hit::Unrelated
}

/// What is in the way.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Cover {
    /// Windows asking for an administrator's yes or a sign-in: the user's to answer, never clicked, closed or hidden.
    Guarded,
    /// A notification or a tooltip: small, on top of everything, gone by itself.
    Notice,
    /// Any other window.
    Window,
    /// A control of the window itself (a banner), its own open menu, or a card of ours: never closed or put behind.
    Own,
}

pub struct Facts<'a> {
    pub exe: &'a str,
    pub class: &'a str,
    /// Always on top and never takes the keyboard.
    pub passive: bool,
    /// The window meant to be clicked, or a menu it has open.
    pub own: bool,
}

pub fn cover_of(f: &Facts) -> Cover {
    if ["consent.exe", "credentialuibroker.exe", "logonui.exe"].contains(&f.exe) {
        Cover::Guarded
    } else if f.own || f.exe.starts_with("tessaya") {
        Cover::Own
    } else if f.exe == "shellexperiencehost.exe" || f.class == "tooltips_class32" || f.passive {
        Cover::Notice
    } else {
        Cover::Window
    }
}

/// One way of getting to the control. None of them clicks anything but the control or a notice's own close button.
#[derive(Clone, Copy, PartialEq, Debug)]
pub enum Way {
    /// Another spot of the same control that is clear.
    Around,
    /// The window meant to be clicked comes to the front.
    Front,
    Wait,
    /// The notice's own close button.
    Close,
}

/// The ways to try, in order; after the last the click is given up.
pub fn ways(cover: Cover) -> &'static [Way] {
    match cover {
        Cover::Guarded => &[],
        Cover::Notice => &[Way::Around, Way::Wait, Way::Close],
        Cover::Window => &[Way::Front, Way::Around, Way::Wait],
        Cover::Own => &[Way::Around, Way::Wait],
    }
}

/// The first way for this cover that has not been tried; three tries is the end of it.
pub fn next(cover: Cover, tried: &[Way]) -> Option<Way> {
    if tried.len() >= 3 {
        return None;
    }
    ways(cover).iter().copied().find(|w| !tried.contains(w))
}

/// What was tried on the way to one control. Things lie on top of each other (a notice over a stranger's window): one
/// that is found underneath gets its own ways, up to three things in all.
#[derive(Default)]
pub struct Tries {
    seen: Vec<isize>,
    tried: Vec<Way>,
}

impl Tries {
    pub fn next(&mut self, cover: Cover, window: isize) -> Option<Way> {
        if !self.seen.contains(&window) {
            if self.seen.len() >= 3 {
                return None;
            }
            self.seen.push(window);
            self.tried.clear();
        }
        let way = next(cover, &self.tried)?;
        self.tried.push(way);
        Some(way)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTEPAD: isize = 10;
    const ITS_MENU: isize = 11;
    const OTHER: isize = 20;

    fn cover(exe: &str, class: &str, passive: bool, own: bool) -> Cover {
        cover_of(&Facts { exe, class, passive, own })
    }

    #[test]
    fn an_item_in_the_programs_own_menu_or_dialog_can_be_clicked() {
        let at = whose(ITS_MENU, NOTEPAD, true);
        assert!(!covers(at, Hit::Inside));
        assert!(!covers(at, Hit::Holder));
    }

    #[test]
    fn the_programs_own_menu_still_covers_the_control_beneath_it() {
        assert!(covers(whose(ITS_MENU, NOTEPAD, true), Hit::Unrelated));
    }

    #[test]
    fn a_click_never_goes_into_another_programs_window() {
        for hit in [Hit::Inside, Hit::Holder, Hit::Unrelated] {
            assert!(covers(whose(OTHER, NOTEPAD, false), hit));
        }
    }

    #[test]
    fn in_its_own_window_only_an_unrelated_control_covers() {
        // Her click-through overlay and Chrome's coarse tab-strip hit test refused two monitors' clicks (D-004).
        for at in [whose(NOTEPAD, NOTEPAD, true), whose(0, NOTEPAD, false)] {
            assert!(!covers(at, Hit::Inside));
            assert!(!covers(at, Hit::Holder));
            assert!(covers(at, Hit::Unrelated));
        }
    }

    #[test]
    fn a_window_in_the_way_is_answered_by_bringing_the_right_one_forward() {
        let c = cover("chrome.exe", "Chrome_WidgetWin_1", false, false);
        assert_eq!(c, Cover::Window);
        assert_eq!(next(c, &[]), Some(Way::Front));
    }

    #[test]
    fn a_notice_is_gone_round_waited_for_then_closed() {
        for c in [
            cover("shellexperiencehost.exe", "Windows.UI.Core.CoreWindow", false, false),
            cover("notepad.exe", "tooltips_class32", false, false),
            cover("chat.exe", "Chrome_WidgetWin_1", true, false),
        ] {
            assert_eq!(c, Cover::Notice);
            assert_eq!(next(c, &[]), Some(Way::Around));
            assert_eq!(next(c, &[Way::Around]), Some(Way::Wait));
            assert_eq!(next(c, &[Way::Around, Way::Wait]), Some(Way::Close));
        }
    }

    #[test]
    fn a_permission_dialog_or_a_sign_in_is_left_to_the_user() {
        for exe in ["consent.exe", "credentialuibroker.exe"] {
            // Even when it looks like a notice, or claims to belong to the window.
            assert_eq!(cover(exe, "tooltips_class32", true, true), Cover::Guarded);
            assert_eq!(next(Cover::Guarded, &[]), None);
        }
    }

    #[test]
    fn a_question_of_ours_is_never_closed_or_put_behind() {
        let c = cover("tessaya.exe", "Chrome_WidgetWin_1", true, false);
        assert_eq!(ways(c), &[Way::Around, Way::Wait]);
    }

    #[test]
    fn what_lies_under_the_first_thing_gets_its_own_tries_but_only_three_things_do() {
        let mut t = Tries::default();
        for way in [Way::Around, Way::Wait, Way::Close] {
            assert_eq!(t.next(Cover::Notice, OTHER), Some(way));
        }
        assert_eq!(t.next(Cover::Notice, OTHER), None);
        assert_eq!(t.next(Cover::Window, OTHER + 1), Some(Way::Front));
        // The first one coming back starts nothing anew.
        assert_eq!(t.next(Cover::Notice, OTHER), Some(Way::Around));
        assert_eq!(t.next(Cover::Window, OTHER + 2), Some(Way::Front));
        assert_eq!(t.next(Cover::Window, OTHER + 3), None);
        assert_eq!(Tries::default().next(Cover::Guarded, OTHER), None);
    }

    #[test]
    fn three_ways_is_the_end_for_one_cover() {
        assert_eq!(next(Cover::Notice, &[Way::Front, Way::Around, Way::Wait]), None);
        assert_eq!(next(Cover::Window, &[Way::Front, Way::Around, Way::Wait]), None);
    }

    #[test]
    fn only_a_notice_is_ever_closed() {
        for c in [Cover::Guarded, Cover::Window, Cover::Own] {
            assert!(!ways(c).contains(&Way::Close));
        }
    }
}
