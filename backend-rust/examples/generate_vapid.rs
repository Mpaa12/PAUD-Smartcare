fn main() {
    let key = webpush::VapidKey::generate();
    println!("VAPID_PRIVATE_KEY={}", key.to_base64());
    println!("VAPID_PUBLIC_KEY={}", key.public_key());
}
