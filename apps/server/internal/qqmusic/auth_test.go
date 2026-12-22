package qqmusic

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

type cgiCall struct {
	Module string         `json:"module"`
	Method string         `json:"method"`
	Param  map[string]any `json:"param"`
}

type cgiRequest struct {
	Comm map[string]any `json:"comm"`
	Req  cgiCall        `json:"req"`
	Req0 cgiCall        `json:"req_0"`
}

func (r cgiRequest) call() cgiCall {
	if r.Req.Module != "" {
		return r.Req
	}
	return r.Req0
}

func TestQRLoginFlowAndCheckLogin(t *testing.T) {
	pollCount := 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/connect/api/v1/qrcode/create" {
			if r.Header.Get("x-connect-uuid") == "" {
				http.Error(w, "missing uuid", http.StatusBadRequest)
				return
			}
			_, _ = w.Write([]byte(`{"code":0,"message":"ok","data":{"qrUrl":"http://txz.qq.com/p?k=abc&f=716027609","qrToken":"tok"},"__context__":"ctx1"}`))
			return
		}
		if r.URL.Path == "/connect/api/v1/qrcode/poll" {
			var p map[string]string
			_ = json.NewDecoder(r.Body).Decode(&p)
			if p["qr_token"] != "tok" {
				http.Error(w, "bad token", http.StatusBadRequest)
				return
			}
			pollCount++
			if pollCount == 1 {
				if p["__context__"] != "ctx1" {
					http.Error(w, "bad context", http.StatusBadRequest)
					return
				}
				_, _ = w.Write([]byte(`{"code":0,"data":{"status":"QR_WAITING","redirectUri":""},"__context__":"ctx2"}`))
				return
			}
			if p["__context__"] != "ctx2" {
				http.Error(w, "context not updated", http.StatusBadRequest)
				return
			}
			http.SetCookie(w, &http.Cookie{Name: "qr_ticket", Value: "TICKET", Path: "/"})
			_, _ = w.Write([]byte(`{"code":0,"data":{"status":"QR_CONFIRMED","redirectUri":"https://y.qq.com/portal/wx_redirect.html?login_type=1&code=thecode&state=state"},"__context__":"ctx3"}`))
			return
		}
		if r.URL.Path == "/cgi-bin/musicu.fcg" {
			var req cgiRequest
			if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
				http.Error(w, "bad json", http.StatusBadRequest)
				return
			}
			call := req.call()
			switch call.Module {
			case "QQConnectLogin.LoginServer":
				if !strings.Contains(r.Header.Get("Cookie"), "qr_ticket=TICKET") {
					_, _ = w.Write([]byte(`{"code":0,"req":{"code":104400}}`))
					return
				}
				if req.Comm["platform"] != "yqq" || req.Comm["cv"] != float64(0) {
					_, _ = w.Write([]byte(`{"code":0,"req":{"code":1000}}`))
					return
				}
				if call.Param["code"] != "thecode" {
					_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":104400}}`))
					return
				}
				http.SetCookie(w, &http.Cookie{Name: "qm_keyst", Value: "MUSICKEY", Path: "/"})
				http.SetCookie(w, &http.Cookie{Name: "qqmusic_key", Value: "MUSICKEY", Path: "/"})
				http.SetCookie(w, &http.Cookie{Name: "uin", Value: "o123456", Path: "/"})
				_, _ = w.Write([]byte(`{"code":0,"req":{"code":0,"data":{"musickey":"MUSICKEY","musicid":"123456"}}}`))
			case "music.UserInfo.userInfoServer":
				if !strings.Contains(r.Header.Get("Cookie"), "qm_keyst=MUSICKEY") {
					_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":1000,"data":{"code":1000}}}`))
					return
				}
				_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"code":0,"info":{"nick":"QQ昵称","logo":"https://avatar.example/1.jpg"}}}}`))
			case "vkey.GetVkeyServer":
				if !strings.Contains(r.Header.Get("Cookie"), "qm_keyst=MUSICKEY") {
					http.Error(w, "missing cookie", http.StatusUnauthorized)
					return
				}
				_, _ = w.Write([]byte(`{"code":0,"req_0":{"code":0,"data":{"sip":["http://aqqmusic.tc.qq.com/"],"midurlinfo":[{"purl":"C400vip.m4a?guid=1&vkey=vip"}]}}}`))
			default:
				http.NotFound(w, r)
			}
			return
		}
		http.NotFound(w, r)
	}))
	defer srv.Close()

	c := NewClient()
	c.graphBase = srv.URL
	c.musicuBase = srv.URL
	ctx := context.Background()

	session, err := c.QRGenerate(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if session.Token != "tok" || session.URL == "" || session.Context != "ctx1" || session.UUID == "" {
		t.Fatalf("session = %+v", session)
	}
	res, err := c.QRPoll(ctx, session)
	if err != nil || res.Status != "waiting" {
		t.Fatalf("first poll = %+v, %v", res, err)
	}
	if session.Context != "ctx2" {
		t.Fatalf("context = %q", session.Context)
	}
	res, err = c.QRPoll(ctx, session)
	if err != nil || res.Status != "confirmed" {
		t.Fatalf("confirm poll = %+v, %v", res, err)
	}
	if res.UID != "123456" || res.Name != "QQ昵称" || res.Avatar != "https://avatar.example/1.jpg" {
		t.Fatalf("profile = %+v", res)
	}
	cookieHeader := cookieMapString(res.Cookies)
	if !strings.Contains(cookieHeader, "qm_keyst=MUSICKEY") || !strings.Contains(cookieHeader, "uin=123456") {
		t.Fatalf("cookies = %q", cookieHeader)
	}
	if res.Cookies["guid"] == "" {
		t.Fatal("missing guid cookie")
	}

	valid, err := c.CheckLogin(ctx, cookieHeader)
	if err != nil || !valid {
		t.Fatalf("CheckLogin valid = %v,%v", valid, err)
	}
	valid, err = c.CheckLogin(ctx, "uin=123456; qm_keyst=EXPIRED")
	if err != nil || valid {
		t.Fatalf("CheckLogin expired = %v,%v", valid, err)
	}

	info, err := c.PlayWithCookie(ctx, "002eDlpu4U223F", cookieHeader)
	if err != nil {
		t.Fatal(err)
	}
	if info.URL != "https://aqqmusic.tc.qq.com/C400vip.m4a?guid=1&vkey=vip" {
		t.Fatalf("play url = %q", info.URL)
	}
}
