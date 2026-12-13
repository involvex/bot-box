#![forbid(unsafe_code)]

fn main() {
    rune::App::new(bot_box::desktop_spec())
        .titlebar(rune::Titlebar::new(bot_box::TITLEBAR_H))
        .run();
}
