use std::{env, io, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=assets");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() != Ok("windows") {
        return;
    }

    let msvc = env::var("CARGO_CFG_TARGET_ENV").unwrap() == "msvc";
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let output = out.join(if msvc { "bridge.res" } else { "bridge.o" });
    let mut compiler = if msvc {
        println!("cargo:rerun-if-env-changed=RC");
        let mut rc = Command::new(env::var_os("RC").unwrap_or_else(|| "rc.exe".into()));
        rc.args(["/nologo", "/fo"]).arg(&output);
        rc
    } else {
        println!("cargo:rerun-if-env-changed=WINDRES");
        let tool = env::var_os("WINDRES").unwrap_or_else(|| {
            if cfg!(windows) {
                return "windres".into();
            }
            let target = env::var("TARGET").unwrap();
            let arch = target.split('-').next().unwrap();
            format!("{arch}-w64-mingw32-windres").into()
        });
        let mut rc = Command::new(tool);
        if !cfg!(windows) {
            // This header-free script needs no target-specific preprocessor.
            rc.arg("--preprocessor=cpp");
        }
        rc.args(["-O", "coff", "-o"]).arg(&output);
        rc
    };
    match compiler.current_dir("assets").arg("bridge.rc").status() {
        Ok(status) if status.success() => {
            if msvc {
                // The resource already supplies the executable's manifest (ID 1).
                println!("cargo:rustc-link-arg-bins=/MANIFEST:NO");
            }
            println!("cargo:rustc-link-arg-bins={}", output.display());
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => {
            println!("cargo:warning=Windows resource compiler not found; building without icon, version and manifest. Set RC (MSVC) or WINDRES (GNU).");
        }
        result => panic!("Windows resource compilation failed: {:?}", result),
    }
}
