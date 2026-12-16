// Package turn implements time-limited TURN credentials using the coturn
// REST API convention (static-auth-secret + HMAC-SHA1).
package turn

import (
	"crypto/hmac"
	"crypto/sha1"
	"encoding/base64"
	"fmt"
	"time"
)

// Server is one entry of an RTCIceServer dictionary.
type Server struct {
	URLs       []string `json:"urls"`
	Username   string   `json:"username,omitempty"`
	Credential string   `json:"credential,omitempty"`
}

// Config is the payload returned to browser clients.
type Config struct {
	IceServers []Server `json:"iceServers"`
}

// Credential computes the coturn REST API username/password pair:
//
//	username = "<expiry unix>:<userID>"
//	credential = base64(HMAC-SHA1(secret, username))
func Credential(secret, userID string, ttl time.Duration, now time.Time) (username, credential string) {
	expiry := now.Add(ttl).Unix()
	username = fmt.Sprintf("%d:%s", expiry, userID)
	mac := hmac.New(sha1.New, []byte(secret))
	mac.Write([]byte(username))
	credential = base64.StdEncoding.EncodeToString(mac.Sum(nil))
	return username, credential
}

// BuildConfig assembles the ICE servers list for a user. STUN entries are
// emitted verbatim when configured; TURN URLs share one freshly minted
// credential pair.
func BuildConfig(stunURLs, turnURLs []string, secret, userID string, ttl time.Duration, now time.Time) Config {
	servers := make([]Server, 0, 2)
	if len(stunURLs) > 0 {
		servers = append(servers, Server{URLs: stunURLs})
	}
	if len(turnURLs) > 0 && secret != "" {
		username, credential := Credential(secret, userID, ttl, now)
		servers = append(servers, Server{URLs: turnURLs, Username: username, Credential: credential})
	}
	return Config{IceServers: servers}
}
