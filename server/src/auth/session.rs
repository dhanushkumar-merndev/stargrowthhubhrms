//! Resolves the session cookie into verified claims for every request.

use axum::{extract::FromRequestParts, http::request::Parts};
use sqlx::PgPool;
use uuid::Uuid;

use super::token::hash_presented;
use crate::{
    app::{AppState, request_id},
    db::Claims,
    error::ApiError,
};

/// A signed-in caller. Extracting it fails with 401 AUTH_REQUIRED when the
/// cookie is missing, malformed, unknown, expired or idle too long.
#[derive(Debug, Clone)]
pub struct Session {
    pub claims: Claims,
    pub token_hash: [u8; 32],
    pub request_id: Uuid,
}

/// A well-formed session cookie that has not been checked yet. Whoever takes
/// this must have the database check it: `resolve`, or rpc::call_as_session.
#[derive(Debug, Clone, Copy)]
pub struct Presented {
    pub token_hash: [u8; 32],
    pub request_id: Uuid,
}

impl FromRequestParts<AppState> for Presented {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let request_id = request_id(&parts.headers);
        let denied = || ApiError::auth_required().with_request_id(Some(request_id.to_string()));
        let token = state.cookie.read(&parts.headers).ok_or_else(denied)?;
        let token_hash = hash_presented(token).ok_or_else(denied)?;
        Ok(Self {
            token_hash,
            request_id,
        })
    }
}

impl Presented {
    pub fn denied(&self) -> ApiError {
        ApiError::auth_required().with_request_id(Some(self.request_id.to_string()))
    }

    pub async fn resolve(self, pool: &PgPool) -> Result<Session, ApiError> {
        let row: Option<(Uuid, Uuid, String)> =
            sqlx::query_as("select session_id, user_id, email from iam.resolve_session($1)")
                .bind(&self.token_hash[..])
                .fetch_optional(pool)
                .await?;
        let (session_id, sub, email) = row.ok_or_else(|| self.denied())?;
        Ok(Session {
            claims: Claims {
                sub,
                session_id,
                email,
            },
            token_hash: self.token_hash,
            request_id: self.request_id,
        })
    }
}

impl FromRequestParts<AppState> for Session {
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &AppState) -> Result<Self, ApiError> {
        let who = Presented::from_request_parts(parts, state).await?;
        who.resolve(&state.db()?.pool).await
    }
}
