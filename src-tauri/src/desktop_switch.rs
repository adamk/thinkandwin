// Test-only macOS application. No account, market, order, or key commands registered.
#![allow(unused,dead_code)]
#[cfg(target_os="macos")] mod alpaca;
#[cfg(target_os="macos")] mod broker;
mod auth { pub mod manage {
    pub fn monitor_status() -> serde_json::Value {
        serde_json::json!({"armed":false,"busy":false,"waiting":false,"tracking":false})
    }
}}
#[cfg(not(target_os="macos"))] fn main(){}
#[cfg(target_os="macos")]
fn main(){
    use tauri::Manager;
    use std::time::Duration;
    std::thread::spawn(||{
        std::thread::sleep(Duration::from_secs(60));
        eprintln!("Desktop navigation timeout");
        std::process::exit(1);
    });
    use std::sync::atomic::{AtomicBool, Ordering};
    static RETURNED: AtomicBool = AtomicBool::new(false);
    let route = broker::guard(tauri::generate_handler![alpaca::open_alpaca_paper,alpaca::focus_main_window]);
    tauri::Builder::default()
        .invoke_handler(move |request|{
            if request.message.command()=="test_returned" && request.message.webview_ref().label()==alpaca::LABEL {
                RETURNED.store(true,Ordering::SeqCst);
                request.resolver.resolve(());
                return true;
            }
            route(request)
        })
        .on_page_load(|view,load| {
            if !matches!(load.event(),tauri::webview::PageLoadEvent::Finished){return}
            eprintln!("Loaded {}",view.label());
            if view.label()=="main" {
                view.eval(r#"if(document.querySelector('#brokerSelector')?.dataset.current==='schwab')window.__TAURI__.core.invoke('open_alpaca_paper',{})"#).unwrap();
            } else if view.label()==alpaca::LABEL {
                let app=view.app_handle().clone();
                let paper=view.clone();
                std::thread::spawn(move|| {
                    std::thread::sleep(Duration::from_millis(500));
                    assert_eq!(app.windows().len(),1);
                    assert_eq!(app.webviews().len(),2);
                    let main=app.get_webview("main").unwrap();
                    assert_eq!(main.size().unwrap(),paper.size().unwrap());
                    paper.eval(r#"if(document.querySelector('#brokerSelector')?.dataset.current==='alpaca')window.__TAURI__.core.invoke('focus_main_window',{broker:'alpaca'}).then(()=>window.__TAURI__.core.invoke('test_returned',{}))"#).unwrap();
                    while !RETURNED.load(Ordering::SeqCst) {
                        std::thread::sleep(Duration::from_millis(50));
                    }
                    eprintln!("Alpaca returned via guarded IPC");
                    tauri::async_runtime::block_on(async {
                        for _ in 0..3 {
                            alpaca::open_alpaca_paper(app.clone()).await.unwrap();
                            alpaca::focus_main_window(app.clone()).await.unwrap();
                            assert_eq!(app.windows().len(),1);
                            assert_eq!(app.webviews().len(),2);
                        }
                    });
                    eprintln!("PASS one window, two isolated views, three round trips");
                    app.exit(0);
                });
            }
        })
        .run(tauri::generate_context!()).unwrap();
}
