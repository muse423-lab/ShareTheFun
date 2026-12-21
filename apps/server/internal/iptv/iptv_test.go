package iptv

import (
	"strings"
	"testing"
)

func TestParseM3U(t *testing.T) {
	input := `#EXTM3U x-tvg-url="https://epg.example/guide.xml"
#EXTINF:-1 tvg-id="one" tvg-logo="https://img/1.png" group-title="News;General",Channel One (720p)
https://cdn.example/one.m3u8
#EXTINF:-1 tvg-logo="https://img/2.png" group-title="Sports",Channel Two
#EXTVLCOPT:http-referrer=https://ref.example/
http://cdn.example/two
#EXTINF:-1 group-title="Movies",DASH Only
https://cdn.example/movie.mpd
#EXTINF:-1 group-title="Music",RTMP Only
rtmp://cdn.example/live
#EXTINF:-1 group-title="General",Duplicate URL
https://cdn.example/one.m3u8
#EXTINF:-1 group-title="General",No URL entry
#EXTINF:-1 group-title="",No group
https://cdn.example/nogroup.m3u8
`
	channels, err := ParseM3U(strings.NewReader(input))
	if err != nil {
		t.Fatal(err)
	}
	if len(channels) != 3 {
		t.Fatalf("channels = %+v", channels)
	}
	if channels[0].Name != "Channel One (720p)" || channels[0].URL != "https://cdn.example/one.m3u8" || channels[0].Group != "News" {
		t.Fatalf("channel 0 = %+v", channels[0])
	}
	if channels[1].Name != "Channel Two" || channels[1].URL != "http://cdn.example/two" || channels[1].Group != "Sports" {
		t.Fatalf("channel 1 = %+v", channels[1])
	}
	if channels[2].Name != "No group" || channels[2].Group != "" {
		t.Fatalf("channel 2 = %+v", channels[2])
	}
}
