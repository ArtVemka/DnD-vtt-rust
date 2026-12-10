
import io, re, sys

def patch(path, pairs):
    s = io.open(path, encoding='utf-8').read()
    for old, new in pairs:
        if old not in s:
            print('MISS:', path, repr(old[:60])); sys.exit(1)
        if s.count(old) != 1:
            print('MULTI:', path, repr(old[:60])); sys.exit(1)
        s = s.replace(old, new)
    io.open(path, 'w', encoding='utf-8', newline='').write(s)
    print('OK:', path)

patch(r'E:\DnD\crates\dnd-desktop\src\main.rs', [(
"""        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
        })""",
"""        .on_window_event(|window, event| {
            // В трей уходит только главное окно: журнал и листы по кнопке \\u00d7
            // должны закрываться по-настоящему, иначе процесс остаётся висеть.
            if window.label() == "main" {
                if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })"""
)])

csp_old = "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*"
csp_new = "connect-src 'self' ipc: http://ipc.localhost asset: http://asset.localhost http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:*"
patch(r'E:\DnD\renderer\journal-window.html', [(csp_old, csp_new)])
patch(r'E:\DnD\renderer\sheet-window.html', [(csp_old, csp_new)])

catch_js = """)().catch((error) => {
    // Без этого окно молча оставалось пустым: например, IPC заблокирован CSP.
    setStatus('\\u041e\\u043a\\u043d\\u043e \\u0436\\u0443\\u0440\\u043d\\u0430\\u043b\\u0430 \\u043d\\u0435 \\u0441\\u043c\\u043e\\u0433\\u043b\\u043e \\u0437\\u0430\\u043f\\u0443\\u0441\\u0442\\u044c\\u0441\\u044f: ' + ((error && error.message) || error), 'error');
    console.error('journal-window', error);
  });"""
patch(r'E:\DnD\renderer\journal-window.js', [(
"""    });
  })();
})();""",
"""    });
""" + catch_js + """
})();"""
)])
print('DONE')
