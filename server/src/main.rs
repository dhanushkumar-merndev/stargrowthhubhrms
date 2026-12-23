use std::sync::Arc;

use hrms_server::{
    app::{self, AppState, Db},
    config::Config,
    db, rpc,
};
use tracing_subscriber::{EnvFilter, fmt, prelude::*};

#[tokio::main]
async fn main() {
    // Local development reads the monorepo-root .env.local. Render injects real env vars.
    #[cfg(debug_assertions)]
    {
        let _ = dotenvy::from_filename(".env.local")
            .or_else(|_| dotenvy::from_filename("../.env.local"));
    }

    let json_logs = std::env::var("LOG_FORMAT").is_ok_and(|v| v == "json");
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("info,tower_http=info"));
    let registry = tracing_subscriber::registry().with(filter);
    if json_logs {
        registry.with(fmt::layer().json()).init();
    } else {
        registry.with(fmt::layer()).init();
    }

    let config = match Config::from_env() {
        Ok(c) => c,
        Err(e) => {
            tracing::error!("configuration error: {e}");
            std::process::exit(1);
        }
    };
    let addr = config.addr;

    let Some(url) = config.database_url.clone() else {
        tracing::error!("configuration error: DATABASE_URL is not set");
        std::process::exit(1);
    };
    let pool = match db::connect(&url, config.database_max_connections).await {
        Ok(p) => p,
        Err(e) => {
            tracing::error!("database connection failed: {e}");
            std::process::exit(1);
        }
    };
    if let Err(e) = db::migrate(&pool).await {
        tracing::error!("migrations failed: {e}");
        std::process::exit(1);
    }
    let catalog = match rpc::Catalog::load(&pool).await {
        Ok(c) => Arc::new(c),
        Err(e) => {
            tracing::error!("cannot read the RPC catalog: {e}");
            std::process::exit(1);
        }
    };
    tracing::info!(functions = catalog.public_len(), "rpc catalog loaded");
    if let Some(secret) = config.device_ingest_secret.as_deref() {
        if let Err(e) = hrms_server::iclock::routes::configure(&pool, secret).await {
            tracing::error!("cannot configure device ingest: {e:?}");
            std::process::exit(1);
        }
        tracing::info!("attendance machine ingest enabled");
    }
    let vapid = match hrms_server::push::Vapid::from_lookup(|k| std::env::var(k).ok()) {
        Ok(v) => v,
        Err(e) => {
            tracing::error!("web push misconfigured: {e}");
            std::process::exit(1);
        }
    };
    if vapid.is_none() {
        tracing::warn!(
            "web push is off (set VAPID_PRIVATE_KEY and VAPID_SUBJECT); the inbox still works"
        );
    }
    // Native-app push is optional: a bad key turns FCM off instead of
    // stopping the API (browsers and the PWA use Web Push above).
    let fcm = match hrms_server::fcm::Fcm::from_lookup(|k| std::env::var(k).ok()) {
        Ok(f) => f,
        Err(e) => {
            tracing::error!("FCM misconfigured, mobile-app push is off: {e}");
            None
        }
    };
    match &fcm {
        Some(f) => tracing::info!(project = %f.project_id, "FCM push for the mobile apps is on"),
        None => tracing::info!(
            "FCM is off (set FCM_SERVICE_ACCOUNT_JSON); the mobile apps get no push, browsers are unaffected"
        ),
    }
    let vapid_public_key = vapid.as_ref().map(|v| v.public_key.clone());
    hrms_server::push::spawn(pool.clone(), vapid, fcm);
    let store = match hrms_server::storage::Store::from_lookup(|k| std::env::var(k).ok()) {
        Ok(s) => s,
        Err(e) => {
            tracing::error!("file storage misconfigured: {e}");
            std::process::exit(1);
        }
    };
    if store.is_none() {
        tracing::warn!("file storage is off (set S3_*, R2_* or FILE_STORE_DIR)");
    }
    hrms_server::jobs::spawn(pool.clone(), store.clone());
    let state = AppState::new(config, Some(Db { pool, catalog }))
        .with_store(store)
        .with_vapid_public_key(vapid_public_key);

    let listener = tokio::net::TcpListener::bind(addr)
        .await
        .unwrap_or_else(|e| panic!("cannot bind {addr}: {e}"));
    tracing::info!(%addr, "hrms-server listening");

    axum::serve(listener, app::router(state))
        .with_graceful_shutdown(shutdown_signal())
        .await
        .expect("server error");
}

/// Render sends SIGTERM on deploys; finish in-flight requests first.
async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! { _ = ctrl_c => {}, _ = term => {} }
    tracing::info!("shutting down");
}
