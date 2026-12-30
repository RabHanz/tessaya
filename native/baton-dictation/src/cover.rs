//! Whether a click meant for a control would land on something else. Judged here, away from Windows, so it is tested on
//! every machine; `uia.rs` reads the facts.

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
    /// A menu or dialog the window itself has open: a window of its own to Windows, a part of it to the user.
    OwnPopup,
    Foreign,
}

/// `own_popups` are the ones the window's own thread shows (`popups_of`), so another program's never counts.
pub fn whose(under: isize, window: isize, own_popups: &[isize]) -> Under {
    if under == 0 || under == window {
        Under::Window
    } else if own_popups.contains(&under) {
        Under::OwnPopup
    } else {
        Under::Foreign
    }
}

/// Another program's window always covers. In the window's own popup the element must be there itself: an open menu
/// still covers the control beneath it.
pub fn covers(under: Under, hit: Hit) -> bool {
    under == Under::Foreign || hit == Hit::Unrelated
}

#[cfg(test)]
mod tests {
    use super::*;

    const NOTEPAD: isize = 10;
    const ITS_MENU: isize = 11;
    const BANNER: isize = 20;

    #[test]
    fn an_item_in_the_windows_own_open_menu_can_be_clicked() {
        let at = whose(ITS_MENU, NOTEPAD, &[ITS_MENU]);
        assert!(!covers(at, Hit::Inside));
        assert!(!covers(at, Hit::Holder));
    }

    #[test]
    fn the_windows_own_menu_still_covers_the_control_beneath_it() {
        assert!(covers(whose(ITS_MENU, NOTEPAD, &[ITS_MENU]), Hit::Unrelated));
    }

    #[test]
    fn another_programs_window_covers() {
        assert!(covers(whose(BANNER, NOTEPAD, &[ITS_MENU]), Hit::Inside));
    }

    #[test]
    fn a_permission_dialog_or_a_notification_on_top_covers() {
        // Both are other programs' windows (consent.exe, the shell), so the window's own list never holds them.
        for on_top in [30, 31] {
            assert!(covers(whose(on_top, NOTEPAD, &[]), Hit::Inside));
            assert!(covers(whose(on_top, NOTEPAD, &[ITS_MENU]), Hit::Holder));
        }
    }

    #[test]
    fn a_menu_the_window_did_not_open_covers() {
        assert!(covers(whose(ITS_MENU, NOTEPAD, &[]), Hit::Inside));
    }

    #[test]
    fn in_its_own_window_only_an_unrelated_control_covers() {
        // Her click-through overlay and Chrome's coarse tab-strip hit test refused two monitors' clicks (D-004).
        for at in [whose(NOTEPAD, NOTEPAD, &[]), whose(0, NOTEPAD, &[])] {
            assert!(!covers(at, Hit::Inside));
            assert!(!covers(at, Hit::Holder));
            assert!(covers(at, Hit::Unrelated));
        }
    }
}
